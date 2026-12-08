# 模型协议与媒体参考

文档类型：参考；负责人：项目维护者；最近核对：2026-12-08。复核周期和触发条件见[文档导航](index.md)。

本页描述[已实现的适配器](../src/host/providers.ts)与[能力定义](../src/shared/contracts.ts)，不是对任何厂商当前线上 API 的兼容认证。真实账户联调仍见[验证记录](verification.md)。

## Doubao Seed Audio 1.5

在原「音频生成」节点选择Doubao，用途为单人配音、多人剧情、音频分轨。视频配声/翻配从视频卡外「声音」菜单和右键进入，打开后固定对应用途；音频卡外及右键可准备分轨，确认提交才创建节点和真实原素材引用。下方卡片保留模型、用途和文字，其他设置点击「参数设置」，按用途显示角色与声音、参考管理、音轨或翻配及输出参数；本次音轨、视频、字幕操作也可在弹层查看。FishTTS仍只用一份真实参考音频，外部保留真实原文和新台词，语速/音量在参数弹层。

设置内音频服务分别保存Fish与Doubao凭据。Doubao固定Base `https://ark.cn-beijing.volces.com/api/v3`与模型`doubao-seed-audio-1-5-261128`，API Key使用Bearer，可选已开通的EP；不与Fish共用Key或自动回退。

设置→无限画布→「Doubao 音色列表」维护名称和voice_type，可搜索/分页及手动新增、编辑、确认删除。内置[官方目录](https://docs.volcengine.com/docs/doubao-voice/tone-list-3?lang=zh)2026-12-08全部606条名称记录、601个ID（473条TTS2.0、25条S2S-O/SC-2.0、108条TTS1.0），跨语言同ID名称逐条保留；来源与hash见[来源清单](doubao-voice-catalog-source.json)。Seed Audio官方音色选择按其speaker文档只取TTS2.0组，手动新增默认该组；其他组在设置可维护，不推定兼容。目录编辑不改旧节点/任务声音，缺失旧ID仍显示原值，新任务使用所选原voice_type编译为`speaker://<voice_type>`，不将自有注册file ID混入官方目录。

配音支持自然语言声音描述、官方speaker ID、2–30秒WAV/MP3参考音频或本画布已注册音色；台词、表演、背景和时间要求分别填写。默认干净人声，模型不支持纯音乐生成。角色编号由宿主按真实来源编排。最多6份声音（含官方/注册声音）、1份视频或1张图片；图片不可混用音视频或官方声音。分轨仅一份2–360秒音频，最多6条目标轨。翻配仅一份中文/英文源视频，目标语言取当前30种列表，自动翻译可填术语，字幕翻配上传真实目标SRT；不传外部音色或韵律。

视频需4–360秒MP4/MOV、12–60FPS，宽高300–6000、总像素172800–2086876、比例0.4–2.5、≤200MiB。图片PNG/JPEG/WebP≤20MiB；参考音频≤15MiB，分轨≤90MiB。接受和供应商提交前按原文件hash及实际探测校验。0.2.188起新任务固定WAV、生成/原文字幕均不输出，采样率8000/16000/24000/32000/44100/48000，语速/音量整数−50至100，音调−12至12；分轨/翻配不发送韵律。旧节点参数不自动改写，新任务快照固定输出；旧任务格式和字幕文件读取/恢复保持，字幕翻配的真实目标SRT仍为输入。

同步POST `contents/generations`，单数content使用text/audio_url/video_url/image_url与实际role；新任务include仅按需选择视频，不请求字幕，也不保存供应商额外返回的未请求字幕。旧快照仍按原请求解析SRT/JSONL。最长等待20分钟，至多5个并发。响应content.audios含真实url/type/description，可附video_url和历史请求字幕；临时URL24小时，立即保存原文件，usage.duration_ms只报告计费用量。没有异步查询API；发出后丢回执保持unknown，不轮询、不自动重提。部分缺轨/附件失败保留成功文件，保存失败只恢复原输出。

注册音色由用户显式「保存此参考为音色」提交真实音频，Files API用purpose=voice；本地按账户、源hash、原requestId和官方file-v-ID绑定。相同源的处理中/unknown不重新上传；有file ID才核对原记录，切账户/到期不使用。原音视频、参考与任务不覆盖。音频端口仅音轨；视频结果在附件面板显式放入画布后连接。

内置Agent先`canvas_select_model(kind=audio)`，audio专业任务声明modelKinds；主级用`canvas_confirm_audio`对准备好的Doubao节点确认每节点一次收费任务，精确输入、声音和输出冻结。旧allowTts、模型选择和Skill都不扩大权限；客户预设仍仅有限草稿，无正式设置/生成。决策见[ADR-0131](adr/0131-model-bound-audio-generation-and-post-production.md)，官方来源见[调研](proposals/doubao-seed-audio-1-5-canvas-integration-v0.1.md)。

## Kling 4.0（0.2.107）

| 提供商 | Base | 提交 | 查询与状态 |
| --- | --- | --- | --- |
| KlingAI（官方中国区） | `https://api-beijing.klingai.com` | POST `text-to-video/kling-4.0` / `omni-video/kling-4.0` | GET `tasks?task_ids=<id>`；data数组的id / submitted、processing、succeeded、failed |
| Model Link | `https://api.modellink.online` | POST `klingapi/text-to-video/kling-4.0` / `klingapi/omni-video/kling-4.0` | GET `klingapi/tasks/{task_id}`；data.task_id / SUBMITTED、IN_PROGRESS、SUCCESS、FAILURE |

两家各配置自己的API Key Bearer，无EP或共用令牌。提交与查询固定为同一提供商，不能用另一家Key查询或自动切换。官方使用新API Key，不接旧AK/SK JWT。文生顶层prompt；Omni的contents含prompt/text与素材type/url/id，绑定引用在接受时映射为@image_N / @video_N。settings为duration、resolution、aspect_ratio，options.watermark_info.enabled固定false。不接独立image-to-video、element、voice或音频开关。

无输入自动文生，有图 / 视频输入自动Omni。图片可选参考图片 / 首帧 / 中间帧 / 尾帧，视频可选特征参考 / 待编辑视频；默认参考图片 / 特征参考，首尾帧及待编辑视频各最多一份。720p / 1080p、3–30秒整数、每次一个结果，默认1080p / 16:9 / 10秒。比例为21:9、16:9、9:16、1:1，Omni另支持adaptive。英文26000 / 非英文11000字符，混合占比合计≤1。

图片最多10份，JPG/JPEG/PNG、≤30MiB、宽高≥300px；视频最多5份，MP4/MOV、≤300MiB，单段3–30秒、总时长≤30秒、宽高700–4553px、总像素≤8294400、24–60FPS；画面比例均0.4–2.5，合计≤15份。实际固定OSS字节在签名URL前重新检查，不把旧存储元数据当校验证据。结果来自outputs中的视频URL，Model Link也允许data.url；原ID严格匹配、查询≥5秒、CDN不带Key。未知响应不重提，保存失败只恢复原输出。来源与兼容策略见[ADR-0081](adr/0081-kling-independent-providers-and-omni-inputs.md)。

## Wan 3.0 / MiniMax H3（0.2.75）

| 系列 | 原厂 base | Model Link base | 提交 / 查询（相对base） |
| --- | --- | --- | --- |
| Wan 3.0 / Prime | `https://maas.qianwenaiapi.com/api/v1`（Aliyun） | `https://api.modellink.online/wan/api/v1`（暂停新增） | POST `services/aigc/video-generation/video-synthesis` / GET `tasks/{task_id}` |
| MiniMax H3（官方另支持Highspeed / Lite / Max） | `https://api.minimax.cn`（MiniMax） | `https://api.modellink.online/hailuo`（仅MiniMax-H3） | POST `v2/video_generation` / GET `v2/query/video_generation/{task_id}` |

0.2.108起按用户确认临时停用Wan Model Link。设置和画布 / Agent候选仅保留Aliyun官方；Host拒绝该网关的新配置和新生成。原模型记录、密钥绑定、节点与历史任务保持，已有外部ID仍由原适配器查询和保存；尚未发送的任务不向停用网关新建请求，不自动换官方或重新提交。恢复需用户确认，见[ADR-0082](adr/0082-temporary-wan-modellink-suspension.md)。Model Link其他系列继续可用。

当前三条可用渠道独立配置Bearer API Key，不需EP；原Wan网关协议保留给历史任务。Wan提交另加 `X-DashScope-Async: enable`，JSON为model、input.prompt / media（type / url）、parameters.resolution / ratio / duration / audio / prompt_extend / watermark；查询读取output，PENDING / RUNNING / SUCCEEDED / FAILED / CANCELED / UNKNOWN分别排队 / 生成 / 保存 / 失败 / 取消 / 过期。H3提交用content.text与image_url / video_url / audio_url的role，resolution / ratio / duration；MiniMax官方另传 `aigc_watermark: false`，Model Link不传该字段，因网关明确拒绝。创建task_id，查询task.id / status / content.url，queued / running / succeeded / failed / cancelled。URI中任务ID编码，严格匹配原ID，成功结果CDN不携带Bearer。

Model Link的Highspeed / Lite / Max不属于可配置或生成候选。之前保存的记录 / 密钥 / 历史快照保留，直接调用配置或生成接口会在外部请求前拒绝；节点需用户重新选择标准H3或官方渠道。既有失败任务不自动重提。

| 限制 | Wan | H3 |
| --- | --- | --- |
| 分辨率 / 输出时长 | 480P / 720P / 1080P；2–30秒 | H3 768P / 2K，Highspeed 768P，Lite / Max 480P / 768P；前三款4–15秒，Max 5–15秒 |
| 参考数量 / 单文件MiB | 图10 / 20，视频5 / 100，音频5 / 15 | 图9 / 30，视频3 / 50，音频3 / 15 |
| 参考音视频时长 | 各自总和≤15秒；输入视频总和+输出≤30秒 | 单段2–15秒，同类总和≤15秒 |
| 实际参考视频 | 至少16FPS | 23.976–60FPS，H.264/H.265，音轨AAC/MP3 |
| 参考画面宽高 / 比例 | 未加入无文档依据的尺寸限制 | 256–5760px，宽/高0.4–2.5 |
| 模式比例 / 音频 | 七种比例含adaptive；可开关同步音频 | 文生具体比例，首尾帧adaptive，Lite参考具体比例；无音频开关 |

共同支持PNG / JPEG / WebP、MP4 / MOV、MP3 / WAV，与当前上传类型取交集；每次输出一个视频。Wan提示词≤20000字符。素材从任务固定OSS版本流式校验再签URL；不使用Seedance预审Asset ID。模式与恢复 / 官方来源见[ADR-0067](adr/0067-wan-and-minimax-native-video-protocols.md)。

Seedance官方预审独立使用AK/SK，Bytedance `ark.cn-beijing.volcengineapi.com` / cn-beijing，BytePlus `ark.ap-southeast-1.byteplusapi.com` / ap-southeast-1，Service ark / Version 2024-01-01。固定官方签名模块1.36.2及离线向量，保留来源与许可证；CreateAssetGroup / CreateAsset / GetAssetGroup / GetAsset / ListAssetGroups / ListAssets，列表Filter.GroupType为单值，Result.Items / NextToken分页。BytePlus送Default，Bytedance不传Moderation。预审Active的可信ID替代对应image_url / video_url / audio_url中的url为`asset://ID`，顺序和role保持；其他来源继续URL。Model Link不使用官方Asset URI。

预审独立格式限制：图片小于30MiB，宽高严格大于300 / 小于6000、比例严格在0.4–2.5；视频最多200MiB，MP4/MOV、2–30秒、480p–4K、24–60FPS；音频最多15MiB，MP3/WAV、2–30秒。实际原字节 / hash / 格式重新读取验证，支持类型仍受现有上传格式限制，模型引用的更窄限制另行验证。真人必须选择该供应商项目已认证LivenessFace组。生成EP与预审ProjectName需用户在官方账户配置为同项目；插件不从API Key推断账户，真实权限需手动联调。详见[ADR-0059](adr/0059-seedance-asset-review-and-frozen-generation-references.md)。

图片UI已接入GPT Image 2.5 Sunburst / Flare、四款Nano Banana和四款Seedream 5.0，视频接入八款Seedance，TTS使用下述真实FishTTS协议。画布只显示完整配置的具体模型与供应商组合，未配置渠道隐藏，不提供Mock候选或后备项；无配置时显示前往设置提示。配置表单保留完整目录，旧Mock节点、媒体与历史任务只读 / 恢复保留，见[ADR-0040](adr/0040-configured-provider-combinations-only.md)。

0.2.17全部Mock的counts为1–10。原Mock Video保留seconds=[4,8,12]；新增Mock Video · 区间使用secondsRange={min:0,max:12,step:1}，默认1秒。区间优先于固定列表，UI不显示区间断点；0秒可保存草稿但提交拒绝。真实协议表中的数量 / 时长保持原限制，派生能力不写入模型记录，见[ADR-0029](adr/0029-generation-sliders-and-audio-wheel.md)。

## 配置与能力

新配置仅允许[内置目录](../src/shared/modelCatalog.ts)。Sunburst=`gpt-image-2.5-sunburst`，Flare=`gpt-image-2.5-flare`；每个模型均支持Model Link（默认优先）与OpenAI。固定API Base为 `https://api.modellink.online/v1` / `https://api.openai.com/v1`；Bearer Token，每个组合独立凭据，无Key不提交。用户不能添加自定义渠道、Model ID或地址，不自动换供应商。

两款GPT图片默认1K / 1:1 / 1张 / 自动背景 / 自动画质；n1–10，最多16张PNG / JPEG / WebP参考图。背景value=auto/opaque/transparent，标签=自动/不透明/透明；画质value=auto/low/medium/high/xhigh/max，标签=自动/低/中/高/超高/最高。分辨率 / 比例来自预计算sizePresets，不用宽高反推标签；23个有效组合与排序规则见[ADR-0045](adr/0045-same-origin-waveforms-and-ratio-order.md)。4K为UHD长边3840，官方将高于2560x1440标为实验支持。

1K是小尺寸档位，16:9 / 9:16 / 21:9分别使用1280x720 / 720x1280 / 1344x576以满足最低像素限制；其余原1K尺寸保持。2K分别2048x1152 / 1152x2048 / 2048x880，4K分别3840x2160 / 2160x3840 / 3840x1648。超宽标签统一21:9，旧7:3尺寸仍可读；实际宽高以按钮title为准，2K / 4K超宽按16对齐略有取整。

所有生图模型只按参数允许项显示，比例顺序为1:1、2:3、3:2、3:4、4:3、4:5、5:4、9:16、16:9、21:9；GPT的4K仅9:16、16:9、21:9，Banana支持档位保留十种比例。不提供25:9或9:25；菜单排序不改变分辨率回退首项或历史size。

### Nano Banana能力与供应商

0.2.42新增以下四款，各有Model Link（默认优先）与Gemini两个独立渠道，使用`gemini-image`协议：

| Model ID | 显示名称 | 分辨率 | 最大参考图 |
| --- | --- | --- | --- |
| `gemini-3-pro-image` | Nano Banana Pro | 1K / 2K / 4K | 14 |
| `gemini-3.1-flash-image` | Nano Banana 2 | 0.5K / 1K / 2K / 4K | 14 |
| `gemini-3.1-flash-lite-image` | Nano Banana 2 Lite | 1K | 1 |
| `gemini-nano-banana-2.1` | Nano Banana 2.1 | 1K / 2K / 4K | 14 |

默认1K / 1:1 / 1张，无背景 / 画质选项，每次只请求1张，不发n或重复请求模拟批量；引用PNG / JPEG / WebP，仍受宿主参考总字节上限约束。Gemini根地址`https://generativelanguage.googleapis.com`，鉴权`x-goog-api-key`；Model Link根地址`https://api.modellink.online`，鉴权`Authorization: Bearer …`。0.2.43起按供应商分别使用Interactions / generateContent，配置仍存根地址、不共享两个系列的凭据。

1K名义宽高依比例顺序为1024x1024、848x1264、1264x848、896x1200、1200x896、928x1152、1152x928、768x1376、1376x768、1584x672。2K / 4K分别乘2 / 4；0.5K乘0.5，21:9为792x168。size仍存于既有节点params，请求从预设取比例与档位；返回资产按实际文件尺寸保存，不能把名义预设当作服务端尺寸保证。

### Seedream能力与供应商

0.2.48新增 `seedream-image`，仅接入文生图 / 图生图，每次1张。Dola为用户指定的NSFW版本，与标准版分开配置，不共享Key / EP。

| Model ID | 名称 | 供应商 | 分辨率 | 最大参考图 |
| --- | --- | --- | --- | --- |
| `doubao-seedream-5-0-260128` | Seedream 5.0 Lite | Model Link / ByteDance | 2K / 3K / 4K | 14 |
| `doubao-seedream-5-0-pro-260628` | Seedream 5.0 Pro | Model Link / ByteDance | 1K / 1.5K / 2K | 10 |
| `dola-seedream-5-0-260128` | Dola Seedream 5.0 Lite | BytePlus | 2K / 3K / 4K | 14 |
| `dola-seedream-5-0-pro-260628` | Dola Seedream 5.0 Pro | BytePlus | 1K / 1.5K / 2K | 10 |

固定Base：ByteDance `https://ark.cn-beijing.volces.com/api/v3`，BytePlus `https://ark.ap-southeast.bytepluses.com/api/v3`，Model Link `https://api.modellink.online/v1`。全部Bearer；官方必须配置EP，请求model发送EP，Model Link发送上表Model ID，无EP配置。设置以外始终显示逻辑name / model_id，不显示EP。旧十二模型UUID保持，新六组合追加。

默认2048x2048 / 2K / 1:1，无背景 / 画质选择。八比例顺序1:1、2:3、3:2、3:4、4:3、9:16、16:9、21:9；每档宽高采用[明确表](../src/shared/modelCatalog.ts)，不是把档位当作最长边。Pro自定义总像素范围921600–4624220；Lite3686400–16777216，界面仅提供24个预设。

文字与参考图均`POST images/generations` JSON，字段model、prompt、size、response_format=b64_json、output_format=png。文字省略image；单参考image为data URL字符串，多参考为有序数组；不使用images/edits或multipart。Lite发送sequential_image_generation=disabled，Pro省略；不发n / stream / 扩展能力参数。

参考PNG / JPEG / WebP单份≤30MiB、宽高>14、总像素≤3600万、比例1:16至16:1，另受默认20MiB总参考限额。结果Base64按实际MIME / 扩展名 / 尺寸保存OSS，不信任响应size；URL回退下载不传Bearer。拒绝、超时 / 无有效单图均为本地failed，无自动重提 / 换供应商。已接受任务固定EP和Key版本，OSS发布失败只重试原输出。依据见[ADR-0053](adr/0053-seedream-endpoint-routing-and-model-identity.md)和[状态更正](adr/0054-no-result-submission-failure-and-seedream-id-correction.md)，真实联调206–213。

### Seedance能力与供应商

八型号 / 十二组合独立配置，UUID追加在原十八组合之后。官方Key和EP按型号配置，Model Link只填Key；画布、只读历史和任务中心显示名称 / Model ID，不显示EP。

| Model ID | 名称 | 供应商 | 分辨率 | 输出时长 |
| --- | --- | --- | --- | --- |
| `doubao-seedance-2-0-260128` | Doubao Seedance 2.0 | Model Link / ByteDance | 480p / 720p / 1080p / 4k | 4–15秒 |
| `doubao-seedance-2-0-mini-260615` | Doubao Seedance 2.0 mini | Model Link / ByteDance | 480p / 720p | 4–15秒 |
| `doubao-seedance-2-0-fast-260128` | Doubao Seedance 2.0 fast | Model Link / ByteDance | 480p / 720p | 4–15秒 |
| `doubao-seedance-2-5-260628` | Doubao Seedance 2.5 | Model Link / ByteDance | 480p / 720p / 1080p | 4–30秒 |
| `dreamina-seedance-2-0-260128` | Dreamina Seedance 2.0 | BytePlus（NSFW） | 480p / 720p / 1080p / 4k | 4–15秒 |
| `dreamina-seedance-2-0-mini-260615` | Dreamina Seedance 2.0 mini | BytePlus（NSFW） | 480p / 720p | 4–15秒 |
| `dreamina-seedance-2-0-fast-260128` | Dreamina Seedance 2.0 fast | BytePlus（NSFW） | 480p / 720p | 4–15秒 |
| `dreamina-seedance-2-5-260628` | Dreamina Seedance 2.5 | BytePlus（NSFW） | 480p / 720p / 1080p | 4–30秒 |

默认720p / 16:9 / 5秒 / 单条，音频开关默认开启；不模拟批量请求。比例为1:1、3:4、4:3、9:16、16:9、21:9及自动；2.5首尾帧仅自动跟随首帧。2.0 4k与2.5 1080p可能使用H.265 / 10-bit，浏览器可播放性需用户验证。

无引用自动文生视频，不提供手动text选项；连线 / @ / 上传接入首份素材自动reference。有引用时节点底部下拉仅参考生视频 / 首尾帧，frames只手动切换；部分移除保留frames，清空切text并清除角色，重接默认reference。参考模式支持混合输入，2.0系列最多9图 / 3视频 / 3音频，音频必须搭配图或视频；2.5最多30图 / 10视频 / 10音频，允许纯音频参考。首尾帧最多两图，默认连接顺序首 / 尾，图上角色可交换，剩一图仅首帧；不允许视频 / 音频。已连接不兼容素材时拒绝切frames，见[ADR-0056](adr/0056-seedance-mode-inference-from-references.md)。新提交按当前引用推导，已接受任务保持原模式。

参考图PNG / JPEG / WebP≤30MiB，宽高300–6000、比例2:5至5:2；视频MP4 / MOV≤200MiB、H.264 / H.265、24–60 FPS，像素总数407696–8295044，音轨AAC / MP3；音频WAV / MP3≤15MiB。音视频各自单文件时长至少2秒、总时长2.0不超过15秒 / 2.5不超过30秒。提交前Host对固定OSS字节逐份hash及实际元数据校验；生成视频参考绕开图片maxReferenceBytes聚合预算，原上传maxMediaBytes仍有效。

| 供应商 | 固定Base | model字段 | 鉴权 |
| --- | --- | --- | --- |
| ByteDance | `https://ark.cn-beijing.volces.com/api/v3` | 配置EP | Bearer |
| BytePlus | `https://ark.ap-southeast.bytepluses.com/api/v3` | 配置EP | Bearer |
| Model Link | `https://api.modellink.online/seedance/api/v3` | Model ID | Bearer |

三渠道POST `contents/generations/tasks`，普通请求JSON为model、content、resolution、ratio、duration、generate_audio、watermark=false；content先文字，再按referenceIds顺序发送image_url / video_url / audio_url及reference_image / reference_video / reference_audio，首尾帧role改为first_frame / last_frame。2.5参考模式额外发送omni_reference_task_type=reference，不接入edit、modify或extend。

0.2.174开放标准2.5的Draft模式，样片请求加draft=true，resolution固定480p；普通成片省略draft。基于样片的成片请求仅发model、content=[{type:"draft_task",draft_task:{id:原供应商任务ID}}]、resolution及watermark=false，不重发提示词、参考或其他生成参数。ByteDance / Model Link成片仅1080p，BytePlus可1080p / 4k；普通2.5尺寸目录仍保持上表。原样片快照的模型、EP和Key固定，后改节点/配置不替代它。

有效期从供应商created_at（秒）开始，ByteDance / Model Link为7天；BytePlus在2026-10-28 10:00（UTC+8）以前创建为7天，之后14天。未收到真实时间时不猜测、不可生成成片；到期只禁用供应商成片入口，已保存视频仍可查看/下载。仅具体样片输出显示徽章，成片无徽章。详见[ADR-0128](adr/0128-seedance-drafts-and-exact-source-finalization.md)；真实账户权限、计费和编码仍需手验。

所有引用完成检查后重新签名24小时URL，不使用页面缓存、不写入快照。创建返回id；GET `contents/generations/tasks/{id}`，至少间隔3秒。queued / running等待，succeeded读取content.video_url，failed / cancelled / expired结束失败；不匹配ID或无效返回不自动重提。结果下载不转发模型Key，随后暂存 → OSS；重启固定原ID / EP / Key，保存失败只恢复原结果。

来源与研究边界见[ADR-0055](adr/0055-seedance-video-modes-and-independent-provider-routing.md)，真实三渠道 / 八型号权限与效果待[用户验收](manual-tests.md)214–219。

以下表格为保留的旧适配器协议，不代表新配置可任意使用这些模型。旧配置与快照仍能读取和恢复，新的设置页只提供已接入目录。

| protocol | 类型 | 尺寸 | 数量 / 时长 | 参考输入 |
| --- | --- | --- | --- | --- |
| `openai-image` | image | 1024x1024、1536x1024、1024x1536 | 1 / 2 / 4 张 | 最多 16 图 |
| `openai-dalle-3` | image | 1024x1024、1792x1024、1024x1792 | 1 张 | 无 |
| `openai-dalle-2` | image | 256x256、512x512、1024x1024 | 1 / 2 / 4 张 | 无 |
| `openai-video` | video | 1280x720、720x1280；sora-2-pro 另有 1792x1024、1024x1792 | 1 条，4 / 8 / 12 秒 | 最多 1 图 |

以上是保留协议选项，供应商可能额外限制分辨率、格式、数量、权限与参考图尺寸。GPT Image / Sora引用仅PNG、JPEG、WebP；Seedance混合参考以本页独立规则为准。

## 图片请求与返回

GPT Image 2.5无引用时 `POST images/generations`，JSON 为 `model / prompt / size / n / background / quality / output_format`。output_format固定png，缺省background / quality按auto。两个供应商请求格式相同，仅API Base与独立Bearer不同；不传mask、stream、user、safety_identifier、input_fidelity、moderation或response_format。

有引用时使用multipart `POST images/edits`，同名参数转换成字符串，每份参考图为重复 `image[]` Blob，顺序与快照referenceIds一致，文件名按UUID与MIME扩展名构造。Runtime在issued前从OSS限额读取并核验固定对象；最多16图，受参考总字节数上限限制。不支持mask或其他厂商编辑协议，不擅自改成URL字段。

图片响应必须有非空data数组（最多10项）。GPT Image返回b64_json，适配器同时保留旧URL结果支持；逐项验证Base64媒体签名、单文件上限或无内嵌凭据的HTTP(S)URL。有效部分先生成固定UUID并私有暂存；成功保存后数量与n不符将任务记录为failed / PARTIAL_RESULT，保留成功resultIds和说明，不自动重提。没有任何有效输出或无法解析时failed。某份发布失败仍保存其他份，最终save_failed，可重试同次输出描述；不会再次请求模型。

URL 图片下载不带模型 Bearer，允许跟随重定向；若服务返回的图片链接要求额外鉴权，当前不支持。Base64 / JSON 响应需要整体缓冲与解码，不是全程零拷贝；媒体字节上限与 JSON 大小上限并不等于进程峰值内存限制。

### Nano Banana原生请求与Base64返回

Gemini按2026-10-28[图片文档](https://ai.google.dev/gemini-api/docs/image-generation?authuser=4&hl=zh-cn)与[Interactions REST](https://ai.google.dev/api/interactions-api)使用`POST /v1beta/interactions`，发送`model / input / store:false / response_format`。input首项为`{type:"text",text:prompt}`，随后各参考图为`{type:"image",mime_type:实际MIME,data:Base64}`；referenceIds顺序与快照保持。

response_format为`{type:"image",delivery:"inline",mime_type:"image/jpeg",aspect_ratio:比例,image_size:档位}`，0.5K在线值是`512`。不发送GPT的prompt / size / n / background / quality顶层字段；不启用stream、会话存储或previous_interaction_id。

完成响应只提取steps中model_output的image内容，读取`data / mime_type`，不把thought图片当作最终结果。编码长度与字符、单图字节上限、MIME与文件签名一致性、sharp元数据均验证；PNG / JPEG / WebP结果使用实际扩展名、MIME、宽高。Base64先落私有恢复暂存，描述持久化后只保留固定ID / 暂存 / OSS定位，不把Base64放入图或任务表。模型可能返回多份最终图片，沿用数量不符的部分失败记录，已保存结果仍保留。

Gemini的status为failed / cancelled时明确失败；其他非completed状态、没有最终图片或无法识别图片也标为本地failed。无自动切渠道、重提或通用图片ID查询。save_failed有暂存时只重试同次OSS发布。原接入见[ADR-0048](adr/0048-banana-native-image-protocol.md)，当前分类见ADR-0054。

Model Link按用户更正的[generate-content图片文档](https://ai.google.dev/gemini-api/docs/generate-content/image-generation?hl=zh-cn&authuser=4)使用`POST https://api.modellink.online/v1/models/{model_id}:generateContent`，Bearer鉴权。REST示例路径是`/v1`；模型ID在路径中，不发送Interactions的model / input / store / response_format。请求如下：

```json
{
  "contents": [{"parts": [
    {"text": "提示词"},
    {"inline_data": {"mime_type": "image/png", "data": "参考图Base64"}}
  ]}],
  "generationConfig": {
    "responseModalities": ["TEXT", "IMAGE"],
    "imageConfig": {"aspectRatio": "1:1", "imageSize": "1K"}
  }
}
```

无参考图时只有text，参考顺序按referenceIds。imageSize为512 / 1K / 2K / 4K中当前型号允许项，不指定输出MIME、工具、会话历史、candidateCount或流式。读取第一candidate的content.parts，接受inlineData / inline_data与mimeType / mime_type；过滤thought和文本，其他候选不作为额外结果。图片共用原Base64校验、实际尺寸和OSS发布。

promptFeedback明确blockReason或候选明确安全 / 无图finishReason映射failed；非STOP的其他结束原因、空候选 / 无最终图片和无效图片也映射本地failed。finishReason缺省时仍需有效最终图片，不用思考图凑结果；不自动回落到Interactions或重新请求。原失败任务保留，更新后用户主动生成新的任务。协议更正见[ADR-0049](adr/0049-modellink-banana-generate-content.md)，状态更正见ADR-0054，真实账户兼容仍由用户联调。

## 保留的Sora视频请求与返回

`POST videos` JSON 发送 `model / prompt / size / seconds`，**seconds 为字符串**。单图引用读取文件并编码为：

```json
{
  "input_reference": {
    "image_url": "data:image/png;base64,..."
  }
}
```

这是保留Sora适配器的wire格式；该协议不使用multipart视频创建，不支持video / audio reference。

创建和 `GET videos/:id` 查询都要求非空字符串 `id`（最长 512）与 `status`：

| 供应商 status | 本地映射 |
| --- | --- |
| queued | queued |
| in_progress | generating |
| completed | saving，下载完才 completed |
| failed | failed；读取 `error.message` 或默认错误 |

查询返回 ID 必须与所查 ID 一致。有限 progress 截到 0–100；其他状态或无有效 ID 视为不明确响应。完成后构造 `GET videos/:id/content`，使用原配置 Bearer，同 origin 且禁止重定向。未实现 webhook、SSE、取消或获取缩略图。

## FishTTS 请求与返回

0.2.171：用户于2026-11-19向ModelLink对接确认，当前接口已不支持reference_id，只支持参考音频。插件必须一份真实音频与真实原文，统一发送application/msgpack：`{text:新朗读文字,references:[{audio:实际字节,text:参考原文}],prosody:{speed,volume},format:"mp3"}`；Header model:s1保持。没有音频不回退JSON/默认音色，旧任务不重提交。下方ID请求只记录历史文档行为，已由[ADR-0126](adr/0126-fishtts-audio-reference-only.md)替代；线上音色效果由用户验收。

0.2.122重新核对上述[接口文档](https://apidoc.modellink.online/388232172e0)：references是参考音频列表，MessagePack序列化且覆盖reference_id；每项audio为实际二进制、text为参考音频原文。文档未声明数量上限，用户要求本插件只接一份。音频复刻请求`Content-Type: application/msgpack`，body为`{text:新朗读文字,references:[{audio:音频字节,text:参考原文}],prosody:{speed,volume},format:"mp3"}`，不传reference_id；仍Header model:s1 / Bearer。采用@msgpack/msgpack 3.1.3，不自写编码器、不发Base64 JSON。参考原文字段为params.reference_text，与prompt分开；有效音频签名和maxReferenceBytes在issued之前核对。旧ID路径仍用原JSON。音色目录仅官网公开页读取，不能据此证明网关s1接受该音色；真实试听及复刻效果待用户联调。详情见[ADR-0091](adr/0091-fish-voice-discovery-cloning-and-chat-auditions.md)。

0.2.35：语音节点独立读取TTS的has_api_key，未配置 / 读取中 / 读取失败均提示并禁用生成；Host新任务接纳同时要求配置记录和非空Key。空Key记录与清除后的记录不能生成，已接受任务仍用原凭据版本恢复，见[ADR-0041](adr/0041-tts-configuration-readiness.md)。

0.2.31核对：文档的model是**Header参数**，请求固定 `model: s1`，与Content-Type和Authorization并列；Body不增加model。原实现漏传该Header会默认speech-1.5，而文档注明只有s1支持情绪处理。text / reference_id / prosody.speed / prosody.volume / format=mp3与文档一致，其他可选项使用供应商默认值。内部任务model_id仍fish-tts，无历史快照迁移；见[ADR-0038](adr/0038-model-configuration-summary-and-tts-header.md)。

来源：[表达指南](https://apidoc.modellink.online/7812015m0)、[TTS接口](https://apidoc.modellink.online/388232172e0)，2026-10-27核对。`POST https://api.modellink.online/fish/v1/tts`，JSON为 `{"text":"(happy) 你好","reference_id":"音色ID","prosody":{"speed":1,"volume":0},"format":"mp3"}`。reference_id空时省略；speed为有限正数、volume有限且可负数，文档未给上下界。新设置仅使用固定完整端点、不追加路径，独立Model Link凭据；旧任务仍使用原快照地址 / 密钥。有Key时Bearer，禁止重定向。节点无图片/视频模型选择；0.2.122起可选单音频输入复刻。

@从文档选择 `(happy)`、`(sad)`、`(soft tone)`、`(in a hurry tone)`、`(laughing)`、`(break)`、`(long-break)` 等，按文档拼写原样发送，支持叠加；不是资产引用或 `[参考图N]`。英文情绪标签须句首，语调 / 声音效果可放其他位置，界面提示位置规则。

0.2.19界面将上述已知值显示为中文文字徽章，例如 `@平静`；节点prompt、任务快照和请求text仍为 `(calm)` 等原始值，复制也是原值。普通 / 未知括号文本不转换，无新增DTO或数据库字段。

成功返回直接音频字节，按实际流与maxMediaBytes、请求超时和音频签名验证写入UUID暂存；MIME / 最终扩展名以文件头为准。失败JSON读取 `message` 或 `error.message`，最大64KiB并脱敏。401 / 402 / 422为明确失败；超时 / 5xx等不明确，沿用不自动重提规则。暂存描述持久化后保存失败可重试同次音频，不再次请求TTS；没有供应商任务ID / 查询恢复 / 即时流播放。真实账户、音色ID和情绪效果尚待人工联调。

## 超时、错误分类与结果恢复

0.2.44允许同节点再次提交图片 / 视频 / TTS，每次仍为独立请求 / 固定快照，适配器不合并批次、不改n或供应商并发配置。历史卡片由任务结果派生，不新增真实视频渠道。未知响应仍不自动重提，已有暂存只恢复同任务保存；见[ADR-0050](adr/0050-submission-history-and-expanded-result-ports.md)。

所有协议请求使用宿主终止信号和可配置超时；提交 / 查询禁止重定向。非成功响应错误 JSON 最多读取 64 KiB；成功 JSON 上限为 `ceil(maxMediaBytes × 1.4) + 1 MiB`。

0.2.130起，GPT Image、Seedream和Nano Banana的文生图 / 图生图请求使用`imageRequestTimeoutMs`，默认600000ms（600秒），范围1000–600000ms，覆盖发送至JSON响应体读取完成；未显式设置的新旧宿主配置均使用此默认值。图片任务lease按图片 / 通用超时较大值乘8设置，保持原占用策略。视频提交 / 查询、FishTTS及输出URL下载继续使用`requestTimeoutMs`，默认120000ms。宿主停止仍立即取消等待；本地600秒不保证网关 / 模型服务等待同样时长，也不是任务整体耗时上限。没有新增重试或供应商请求。

生图请求通过固定版本`undici`的dispatcher组合接口，将headersTimeout / bodyTimeout同步为图片期限，避免Node内置fetch默认300秒等待限制。组合沿用宿主全局dispatcher与连接 / 代理策略，只作用于本次图片请求，不替换全局dispatcher；总等待仍由AbortSignal限制。通用请求不传此组合。

HTTP 4xx 除 408 / 409 / 429 外为明确拒绝；超时、网络、5xx、上述三种 4xx，以及无法识别的成功响应仍无法证明远端副作用。首次提交无结果 / 可查询ID时统一结束为本地failed并解锁节点，不自动重提。视频已有 ID 时临时错误继续轮询，明确查询错误暂停为 unknown，可以恢复原 ID 查询。此分类不代表供应商计费语义保证，见ADR-0054。

输出描述在下载前保存。恢复保存使用同一描述 / ID / objectKey；已发布对象核验后跳过，存在暂存时只重试OSS发布，不重新下载过期输出。尚未得到暂存时仍依赖原供应商链接；已有视频ID且无描述可重新查询content路径，已有描述不自动刷新供应商URL。图片无通用服务任务查询或幂等协议。

0.2.37新增统一modelReferenceUrl：真正提交URL协议前核验固定对象，生成24小时新签名，不用页面1小时缓存，不持久写入快照。Seedance按固定对象流式检查并签名；图片multipart与保留Sora data URL仍使用字节准备，无参考的FishTTS保持原格式。真实模型抓取待用户验收；参考准备失败不置issued或发送付费请求。见[ADR-0043](adr/0043-object-storage-and-expiring-media-access.md)。

## 导入与保存格式

| 识别种类 | 当前内容头识别的 MIME / 常见容器 |
| --- | --- |
| image | PNG、JPEG、GIF、RIFF WebP |
| video | ISO BMFF ftyp（常见 MP4）、qt MOV、EBML（按 WebM 标记） |
| audio | ID3 / MPEG 帧头 MP3、RIFF WAV、Ogg、FLAC、M4A ftyp |

识别器只采集文件前 512 字节做签名判断，并检查预期 image / video / audio 种类；不是完整解码器，也不能证明容器内部编码或整个文件有效。部分 ftyp / EBML 容器归类比较宽泛，浏览器仍可能无法播放；不能把表述写成支持任意 MP4 / WebM 编码。

SVG 不接受；已识别的 HEIC / AVIF 等 ftyp 品牌拒绝，其他未支持内容拒绝。PNG / GIF / VP8X WebP 可从头部取得尺寸；其他尺寸 / 时长主要来自浏览器 best effort 探测，生成视频没有服务端时长解析。

所有导入 / 生成结果通过限额流写到临时文件，签名检查后 fsync 与 rename；失败清除本次临时文件。单文件上限、参考图总上限与配置范围见[运行指南](operations.md)。

## 新增协议的改动范围

新增协议需要同时更新：shared 的枚举 / 标签 / 能力 / 默认参数 / 校验；Providers 的提交、查询、输出与错误映射；设置页的协议选择；服务恢复测试和[手动验收](manual-tests.md)；相关参考文档及必要的新 ADR。

适配器只接收提交快照，返回统一 ID / 状态 / 输出描述；不得借机修改 graph 或把密钥加入公开 DTO。相关决定见 [ADR-0002](adr/0002-node-types-and-provider-capabilities.md)。
