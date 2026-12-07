import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-skill'
import { scopeOf } from '@deepseek-ai/dsh-scope'
import { z } from 'zod'
import { createHash } from 'node:crypto'
import { version } from '../../../package.json'
import { API_SCHEMAS, API_LIMITS } from '../../shared/canvasApi/contracts'
import { apiFailure } from './service'
import { CanvasError } from '../store'
import skillText from './skills/canvas-api-operation/SKILL.md?raw'
import { EXTERNAL_OPERATOR_CAPABILITIES } from '../agent/capabilities'

export const name = 'dsh-canvas-api-preset'
export const inject = ['canvasOperators', 'tools', 'skills', 'systemPrompt', 'agents', 'agentPresets', 'userQuestions']
export const Config = z.object({ catalogRead: z.boolean().default(false) }).strict()
// The native presenter supports a structural subset; full limits stay enforced by the same Zod source.
function nativeSchema(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(nativeSchema)
  if (!value || typeof value !== 'object') return value
  const schema = value as Record<string, unknown>, result: Record<string, unknown> = {}
  for (const key of ['type', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const', 'oneOf', 'description']) if (Object.hasOwn(schema, key)) {
    result[key] = key === 'properties' ? Object.fromEntries(Object.entries(schema[key] as object).map(([name, child]) => [name, nativeSchema(child)])) : nativeSchema(schema[key])
  }
  if (schema.anyOf) result.oneOf = nativeSchema(schema.anyOf)
  return result
}
/** Install only inside an actual preset composition; never globally broaden customer's restrictions. */
export function apply(ctx: Context, config: Partial<z.infer<typeof Config>> = {}) {
  const input = Config.parse(config), scope = scopeOf(ctx)
  if (!scope) throw new CanvasError('画布能力必须局部挂载在预设中', 403, 'ACTOR_UNTRUSTED')
  const service = ctx.canvasOperators, content = skillText.replace(/^---\n[\s\S]*?\n---\n/, '')
  const sha256 = createHash('sha256').update(content).digest('hex')
  const skill = { name: 'canvas-api-operation', version, sha256 }
  const mount = service.mount(scope, input.catalogRead, skill), provider = `dsh-canvas/canvas-api/${version}/${mount.id}`
  ctx.skills.register({ name: skill.name, description: '读取已批准画布并准备精确草稿操作', content, provider, source: 'bundled',
    invocation: { modelInvocable: true, userInvocable: false }, metadata: { version, sha256 } })
  ctx.systemPrompt.section({ name: 'canvas-api:operation', order: 46, interpolate: false, text: content })
  ctx.on('agent/pre-step', async ({ agent, messages }, next) => { service.userTurn(agent, messages); return next() })
  ctx.effect(() => () => service.unmount(mount))
  for (const tool of EXTERNAL_OPERATOR_CAPABILITIES.tools) {
    const definition = {
      name: tool, description: tool === 'canvas_api_access'
        ? '请求画布授权卡片：需要编辑且edit未granted时主动调用mode=edit，并说明操作原因；用户点击允许后自动授权，无需用户点击画布顶部按钮。真实ID取canvas_api_session.openedCanvas或已批准记录，不能自行声称已授权。'
        : `${tool}：按随包canvas-api-operation方法访问当前授权范围；权限由宿主核验，不提供任意文件、生成或管理员操作。`,
      parameters: nativeSchema(JSON.parse(JSON.stringify(z.toJSONSchema(API_SCHEMAS[tool])))) as any,
      output: { schema: { type: 'object' as const }, render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: JSON.stringify(value) }] },
      execute: async (args: unknown, exec: Parameters<typeof service.actor>[0]) => {
        try {
          const actor = service.actor(exec, mount, tool)
          const loaded = await ctx.skills.get(skill.name, { scope: scopeOf(exec.agent!.ctx), signal: exec.signal })
          if (!loaded || loaded.provider !== provider || loaded.metadata?.sha256 !== sha256 ||
            createHash('sha256').update(loaded.content).digest('hex') !== sha256)
            throw new CanvasError('画布操作方法来源不匹配', 403, 'SKILL_UNTRUSTED')
          const result = await service.call(actor, tool, args)
          if (Buffer.byteLength(JSON.stringify(result)) > API_LIMITS.maxOutputBytes) throw new CanvasError('输出超过有界读取限制', 413, 'LIMIT_EXCEEDED')
          return JSON.parse(JSON.stringify(result))
        } catch (error) { return apiFailure(error) }
      },
    }
    ctx.tools.register(definition)
    mount.tools.set(tool, ctx.tools.get(tool, scope)!)
  }
}
