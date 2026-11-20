# 无限画布 · DeepSeek Harness 插件

0.2.171：FishTTS 改为只用一份参考音频生成，填写参考音频原文与本次新朗读文字，移除音色 ID 输入；旧 ID 节点可接音频，历史记录保留。音色查找子 Agent 暂时禁用，主级协调音频，audio 准备语音规格。见[参考音频契约](docs/adr/0126-fishtts-audio-reference-only.md)。

0.2.170：主 Agent 可查找其他画布的具体素材，执行子 Agent 按精确清单独立引入图片、视频和音频，后续使用目标新 ID。复用原请求恢复与审核继承，复制期间接管、切换或目标变动会阻止提交；纯引入无需选生成模型。见[跨画布引入权限](docs/adr/0125-scoped-agent-cross-canvas-media-import.md)。

0.2.168：物品先筛必要性。普通一两次物件直接写视频提示词，陈设随场景；跨片段复用且需同件外观、标志/关键剧情/用户指定物品才独立。主 Agent 复核后确定生图数量，专业规格与节点准备必须引用实际入选条目，普通物件无图不阻塞视频。见[物品资产筛选](docs/adr/0123-prop-necessity-selection-before-asset-generation.md)。

0.2.167：阶段按完整用户目标交付。分批保存、专业返回、复核与部分节点只更新进度，全部必交成果齐全才交审；真实用户输入、点击生成和无法继续的问题仍暂停。8份规划可分批完成但统一审核，8个节点全部准备后统一交生成。见[完整目标阶段](docs/adr/0122-goal-based-stages-and-continuous-internal-work.md)。

0.2.166：人工操作后保留仍有效的图片/视频模型确认，主 Agent 在派发前检查模型、参数与真实引用；缺少确认先在主级处理。零成果失败可继续补前置；并行子 Agent 只核自己的清单。部分成果交付的阶段粒度由0122调整。见[派发与模型确认](docs/adr/0121-model-confirmation-lifetime-and-dispatch-preflight.md)。

0.2.165：子智能体自动压缩上下文，长专业任务按小单元及时保存并有限续接；推理强度随主智能体当前选择自动同步。已保存成果保留，取消或真实错误停止续接。见[子级执行](docs/adr/0120-child-compaction-work-units-and-reasoning-sync.md)。

0.2.163：同套房、楼内房间先生成共享父场景，再用真实父图派生子场景。全景实际检查四周、顶部、地面与接缝，缺区先补图后派生；子房间全景仍21:9，隐藏空间按明确布局依据处理。见[父场景与覆盖](docs/adr/0118-parent-scene-provenance-and-panorama-coverage.md)。

0.2.161：人物、物品资产默认16:9多视图，场景全景21:9并规划四周与顶底覆盖；选型按真实比例能力筛选。场景细节从用户认可的全景参考派生，各阶段仍先检查。见[资产覆盖与选型](docs/adr/0116-multiview-assets-and-panorama-model-requirements.md)。

0.2.162：关键创作阶段完成后，Agent展示成果卡片并结束回复；下一条消息正常继续、改稿或答疑，无需固定措辞确认。“改吧，继续”不再被阶段确认拦截；卡片仍打开右侧原文档。见[阶段接续](docs/adr/0117-stage-reply-boundaries-without-consent-gates.md)。

0.2.159：暂时移除对话左上角 Agent 空间展示，保留实现与消息协同胶囊。专业成果改为短回执和分页读取，长任务分段保存，输出额度耗尽时保留已保存成果与续接缺口。见[有界交接](docs/adr/0114-suspended-agent-space-and-bounded-handoffs.md)。

0.2.158：框选媒体时，顶部按钮组增加“Seedance 送审”，批量跳过审核通过项并提交未送审/失败素材；展开堆叠的任意卡片右键均可收起。见[批量送审](docs/adr/0113-selected-media-batch-review-and-stack-collapse.md)。

0.2.157：节点右键增加下载、放大查看、旋转、堆叠与 Seedance 送审等已有操作；审核通过显示“审核已通过”并禁用，失败支持“重新送审”。展开后操作针对右键点到的具体素材，原按钮保留。见[节点右键](docs/adr/0112-node-context-actions-and-review-status.md)。

0.2.156：图片和视频画面双击统一放大查看原文件，普通资源、单份生成和堆叠/历史素材操作一致；不再同时放大画布视口。见[双击查看](docs/adr/0111-consistent-media-double-click-preview.md)。

0.2.155：底部“上传素材”支持从其他画布多选引入图片、视频和音频，底部徽章可移除选择；每份复制为独立媒体节点，并继承符合条件的 Seedance 已通过信息。见[跨画布素材](docs/adr/0110-cross-canvas-independent-media-import.md)。

0.2.154：消息里的协同提示改为小胶囊，显示子 Agent 名称、循环工作视频与工作 / 完成图标；胶囊无点击操作，按主 Agent 调用位置显示。见[消息胶囊](docs/adr/0109-inline-agent-dispatch-capsules.md)。

0.2.153：Agent在正式分镜/生图规格前确认对应模型，按当前型号能力规划生成片段，并自动加载GPT Image、Banana、Seedream、Seedance、MiniMax、Wan或Kling提示词方法。详见[模型创作流程](docs/adr/0108-model-first-planning-and-family-prompt-skills.md)。

<!-- 文档类型：说明；负责人：项目维护者；最近核对：2026-11-19。 -->

<p align="center">
  <img src="src/client/brandLogo.png" alt="无限画布首页：Agent 对话与素材创作画布">
</p>

<div align="center">
  <video src="docs/files/agent-team.mp4" autoplay muted playsinline controls width="800" style="max-width: 100%; height: auto;">
    <a href="docs/files/agent-team.mp4">观看 Agent 团队出镜视频</a>
  </video>
</div>


无限画布是一款 AI 创作插件。你可以在同一张画布里生成图片、视频和语音，整理参考素材，也可以通过对话让 Agent 帮你准备创作内容。

失败任务可在任务中心列表或详情点击“询问 Agent”，打开对话自动诊断；也可直接发送完整任务 ID。Agent只读脱敏记录，区分模型服务原因、插件程序问题与暂无法确定，不自动重试。插件问题可通过固定按钮反馈作者。见[诊断边界](docs/adr/0107-scoped-task-diagnosis-and-fresh-conversation.md)。

![无限画布首页：Agent 对话与素材创作画布](docs/files/image.png)

## 有什么用

你可以用它学习 AI 图片创作、练习分镜、制作个人短片素材，或把一段文字转成语音。尤其适合需要反复尝试、比较结果、保持人物或场景一致的创作过程。

### 生成图片、视频和语音

写下你想要的画面，选择模型与参数，就可以生成图片或视频；也可以上传已有图片，作为下一次创作的参考。

语音生成使用 FishTTS，连接一份参考音频、填写音频原文和本次要朗读的新文字，生成后可以直接试听、下载。

| 类型 | 当前支持的主要系列 |
| --- | --- |
| 图片 | GPT Image、Nano Banana、Seedream |
| 视频 | Seedance、Wan、MiniMax H3、Kling 4.0 |
| 语音 | FishTTS |

插件当前已支持 [Model Link](https://api.modellink.online)，也支持部分模型的官方渠道。具体型号、可用渠道和参数，以插件设置中的列表为准。

### 把素材和创作过程放在一起

- 上传图片、视频、音频，放到画布上整理。
- 用连线把素材接到生成节点，作为真实参考。
- 在提示词里输入 `@`，引用已连接的素材。
- 保留多次生成结果，比较不同尝试，继续复用满意的素材。
- 用文件夹管理画布项目，随时回来继续创作。

生成的素材可以预览、播放和下载，再交给你熟悉的工具完成后续编辑。

### 和 Agent 一起创作

选择「无限画布」Agent，用自然语言描述你的想法。它可以帮你整理需求、准备提示词、连接参考素材、填写节点参数，也可以按需要整理创作方案与分镜。

生图和生视频提示词默认用中文编写；你明确要求英文、其他语言或双语时，Agent 会按你的要求编写。

视频参考按你选的模型规划数量和用途：分镜用于构图，人物、场景和道具原图分别保持细节，提示词用 `@` 逐项说明。模型支持音频时可按角色参考音色，并区分样例和本镜台词；不支持时跳过音色参考。必要素材超出模型上限会明确说明并协调镜头范围。

执行时，画布会跟随 Agent 的操作，并高亮当前节点。你开始操作画布后，会自动切回人工操作，便于查看和调整。

**图片、视频的最终生成由你决定。** Agent 会先让你选择已配置的模型，准备好参数后提醒你检查，并把画布交还给你。你可以修改内容，确认后亲自点击生成。

使用「无限画布」预设时，在对话输入框输入 `#`，可以选择节点或画布素材，再告诉 Agent 你想做什么。手动新建、尚无结果的节点也可选择，例如「#镜头02，帮我改成5秒」或「#镜头02，解释它用了哪些参考」。节点引用在聊天中只显示名称，Agent读取时会了解当前配置与直接上下游的准确素材。工作区文件通过 Harness 原生 `@` 引用。`#` 可以紧接已有文字输入，无需先加空格。其他预设中的 `#` 按普通文字处理。Agent 新建的画布会放在「Agent 创作」文件夹，生成的方案文档会保存到当前工作区。

`#` 菜单会把当前打开的画布和它的分类放在最上面。点击节点行或按 Enter 引用节点，点击右侧箭头或按 Tab 浏览该节点素材；当前展示的结果也能直接选择，素材目录保留同批堆叠及折叠的历史批次。关键词能找到历史文件，大量内容可继续浏览。没有打开画布时，优先展示最近编辑的画布。其他分类按编辑时间排序，点击分类，再选画布；选中的素材始终指向那份原始结果。节点引用明确对象，你的文字明确动作；Agent默认只修改你要求的节点，修改前会核对所在画布和最新保存状态。

![无限画布首页：Agent 对话与素材创作画布](docs/files/image-2.png)

## 怎么开始使用

### 1. 安装插件

准备 DeepSeek Harness 和插件安装包 `dsh-canvas-<版本号>.tgz`，通过 Harness 的插件包安装方式安装，完成后重启 Harness。安装包不用解压，也不用单独构建源码。

如果你通过命令行管理 Harness，可以这样安装；将路径换成实际安装包的完整路径：

```bash
dsh plugin --profile web add "/完整路径/dsh-canvas-版本号.tgz"
```

当前按 Harness `0.2.1-rc.2` 验证。进入 Harness 后，从左侧打开「无限画布」；也可以从对话右侧的开始页打开，让画布和对话并排显示。

### 2. 配置存储和模型

打开「设置 → 无限画布」：

1. 在「对象存储」中填写阿里云 OSS 的 Bucket、地域和访问密钥，测试并保存。
2. 在「模型设置」中选择模型与供应商，填写自己的 API Key；需要 Endpoint ID 的型号再填写对应 ID。
3. 如果要生成语音，配置 FishTTS 的 API Key，并准备一份参考音频及其中实际说出的文字。

素材会保存到你配置的对象存储。模型与存储服务的费用按对应平台的账户规则收取。

![无限画布首页：设置页面](docs/files/image-3.png)

### 3. 完成第一次创作

可以先从一张图片开始：

1. 在项目列表点击「新建画布」。
2. 添加一个「图片生成」节点。
3. 选择已配置的模型，写下想要的画面，调整比例等参数。
4. 如果有参考图，上传并连接到这个生成节点。
5. 点击生成，等待结果，再预览或下载。

想继续制作视频，可以把满意的图片接到视频生成节点，再描述镜头与动作。视频也支持直接用文字生成；参考素材与首尾帧等方式，取决于所选模型。

<table width="100%">
  <tr>
    <th width="50%">选择模型与供应商</th>
    <th width="50%">调整比例与分辨率</th>
  </tr>
  <tr>
    <td valign="top"><img src="docs/files/image-4.png" alt="生成节点的模型与供应商选择" width="100%"></td>
    <td valign="top"><img src="docs/files/image-5.png" alt="生成节点的分辨率与比例参数" width="100%"></td>
  </tr>
</table>

### 4. 尝试对话创作

在 Harness 对话中选择「无限画布」Agent，并为它选择一个支持图片输入的对话模型。对话模型与插件里的图片、视频生成模型是分别配置的。

例如：

> 帮我准备一个 5 秒的视频镜头。使用我上传的这张图作为参考，保持人物外观一致。参数填好后让我检查。

Agent 会根据需求提问、准备节点，并把参数交给你检查。想改效果时，输入 `#` 选择对应素材，再直接描述修改意见即可。

<table width="100%">
  <tr>
    <th width="50%">切换 Agent 预设</th>
    <th width="50%">说出需求</th>
  </tr>
  <tr>
    <td valign="top"><img src="docs/files/image-7.png" alt="切换 Agent 预设" width="100%"></td>
    <td valign="top"><img src="docs/files/image-6.png" alt="说出需求" width="100%"></td>
  </tr>
</table>


## 常用操作

| 想做什么 | 操作方式 |
| --- | --- |
| 添加节点 | 底部「添加节点」，或在画布空白处右键 |
| 上传素材 | 点击上传，或把图片、视频、音频拖进画布 |
| 用已有素材继续创作 | 从素材的输出端点拉线；也可以拉到空白处，新建兼容节点 |
| 查看、修改参数 | 点击生成节点 |
| 查看图片、播放媒体 | 使用节点上的预览、播放按钮 |
| 移动画布 | 按住空格拖动，或用鼠标中键拖动 |
| 缩放画布 | `Command / Ctrl` 加滚轮 |
| 复制、粘贴节点 | 选中后使用 `Command / Ctrl + C / V` |
| 查看生成进度和历史 | 打开顶部「任务」 |

## 本地开发与调试

### 启动独立开发页

需要 Node.js `22.13` 或以上版本。在项目目录执行：

```bash
npm ci
npm run dev
```

打开 <http://127.0.0.1:5173>。开发数据默认放在 `.dev-data/`，存储和模型仍需在页面中配置。

前端修改会热更新；修改后端代码后，用 `Ctrl+C` 停止服务，再重新运行 `npm run dev`。页面问题可以查看浏览器控制台与网络请求，接口问题可以查看启动终端的日志。

需要另一个端口或数据目录时：

```bash
CANVAS_PORT=5174 CANVAS_DATA_DIR=./.canvas-local npm run dev
```

独立开发页适合调试画布、节点和设置。Agent 对话、右侧画布与 Harness 主题等集成功能，需要安装到 Harness 中验证。

### 安装到 Harness 验证

先检查并打包：

```bash
npm run check
npm pack
```

`npm run check` 会检查文档、代码类型、测试和构建；`npm pack` 会在根目录生成当前版本的 `.tgz`。

建议准备一个专用测试环境。没有 Harness CLI 时，先安装：

```bash
npm install -g @deepseek-ai/dsh@0.2.1-rc.2 pnpm
```

**只有首次创建 `canvas-test` 时执行下面这条命令，日常更新不用重复执行：**

```bash
dsh --profile canvas-test --from-default-profile web --help
```

安装当前构建的包：

```bash
PACKAGE_VERSION=$(node -p "require('./package.json').version")
dsh plugin --profile canvas-test add "$(pwd)/dsh-canvas-${PACKAGE_VERSION}.tgz"
```

启动测试环境前，在 `~/.dsh/profiles/canvas-test/cordis.patch.yml` 中，为已有的 `canvas` 插件配置独立的 `dataDir`。具体位置和示例见[运行指南](docs/operations.md#harness-安装更新与测试-profile)；不同测试环境也需要使用不同的数据目录。

然后启动：

```bash
dsh --profile canvas-test --port 8080
```

按终端提示打开页面，验证真实的 Agent 与画布交互。后续修改后，重新检查、打包、安装并重启测试环境即可。

更详细的配置与排障见[运行指南](docs/operations.md)，人工验证项目见[手动验收清单](docs/manual-tests.md)。

## 特别鸣谢

特别感谢 **[Model Link](https://api.modellink.online)** 提供的模型服务与接口能力。

当前插件已经支持通过 Model Link 使用多种图片、视频与语音生成服务。你可以在模型设置中选择 Model Link，使用自己的 API Key 配置对应模型。

## 查看 Agent 空间

Agent 空间展示当前根会话中的智能体运行与协作。对话左上浮卡展开为办公室，缩小为正在工作的角色站台；同角色并行实例只显示一个形象。主 Agent 调用专业或画布执行任务时，消息流在该调用位置立即出现小胶囊：左侧循环该角色的正面工作视频，中间显示名称，右侧工作时使用 Thinking Orbs 的 Agent planning 动画，完成后使用绿色对号，受阻或中断保留异常标记。胶囊没有点击操作；原公开工具记录和宿主回执继续保留，子级完成不代表用户认可。见[Agent 空间](docs/adr/0100-agent-space-upper-left-card-and-working-podiums.md)与[消息胶囊](docs/adr/0109-inline-agent-dispatch-capsules.md)。

## 使用许可

本项目仅限非商业使用。使用、修改或分发时，请保留 Model Link 的署名与超链接；完整要求见 [LICENSE](LICENSE) 和 [NOTICE](NOTICE.md)
