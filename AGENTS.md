# 开发交付规则

- Doubao新任务按[ADR-0131](docs/adr/0131-model-bound-audio-generation-and-post-production.md)固定WAV且不输出生成/原文字幕，编辑器/收费卡/新快照同源投影，旧节点/快照/字幕恢复不迁移；真实目标SRT仍为翻配输入，Fish保持原协议。角色区仅保留目录选择，不增ID输入/目录说明；原生参数子菜单层级高于原弹层且仅作用所属菜单。

- Doubao音色列表按[ADR-0131](docs/adr/0131-model-bound-audio-generation-and-post-production.md)：设置维护官方606名称记录/601个voice_type及目录版本，原别名保留；独立voice-catalog.json按revision CAS保存，缺文件才用内置列表，升级不覆盖用户增删改。Seed Audio选官方TTS2.0范围及手动新增该组，旧节点/快照保持原speakerId，修改目录不换声音、不注册/试听/生成、不扩Agent权限或改图/DDL。

- 音频按[ADR-0131](docs/adr/0131-model-bound-audio-generation-and-post-production.md)：原tts-generation选Fish/Doubao，独立节点仅单人/剧情/分轨，视频配声/翻配从视频卡进入并保留原用途。下方卡片只露模型/独立用途/文字，角色/参考/输出等复用生图视频参数弹层按用途显示，Fish真实原文及新台词保留；真实角色/参考/SRT、多音轨/视频/字幕回执独立sidecar。素材卡外图标入口与右键，提交才同次新节点/真实边、取消不留。Doubao同步20分钟、临时URL立即保存、unknown不轮询/重POST，注册仅用户显式真实音频且绑定账户/hash。主级先选audio模型，专业modelKinds/族Skill绑定；canvas_confirm_audio原生卡核用途/声音/输入/输出与每节点一次收费，旧allowTts不扩权，派发/提交复验及接管失效。音频端口仅真实音轨，视频先显式放画布；Fish单音频/真实原文、voice暂停、视频有声默认及客户有限草稿保持，不改图/DDL/历史身份。

- 多角度相机按[ADR-0130](docs/adr/0130-multiangle-camera-and-same-node-image-editing.md)：图片卡外原顶部图标入口、下方机位面板，真实sourceAssetId及当前模型族prompt，原图预览正放、不重建隐藏图，面板不展示提示词。生成图沿实际原任务尺寸，换模型须匹配原宽高比和分辨率档位，仅无生成记录的上传图可选尺寸。用户显式提交沿原owner generate/修订/回执/Worker，同节点独立task/asset，上传原图保留，引用/下载/端口核真实结果；无新节点/图字段/DDL/历史迁移/Agent工具或付费权限，丢失回执不重POST。

- 客户画布打开与授权按[ADR-0129](docs/adr/0129-opened-canvas-read-and-native-edit-cards.md)：真实owner界面报告当前会话已载入画布只读，绑定实例/挂载/选择ID/顺序并5秒失联失效；GET候选/模型参数不授读权，关闭/切换/撤销/卸载与迟到响应守卫保持。明确撤销后同选择心跳不恢复；显式批准独立保持。#无画布/空图/失权/失败用无插入稳定提示，同预设通知不重探。编辑缺权由canvas_api_access原生卡片、真实允许答案批准，批准后新inspect，不要求顶部按钮、不增工具/付费生成/图/DDL/历史。

- 客户预设聊天#按[ADR-0127](docs/adr/0127-shared-canvas-api-and-scoped-external-operators.md)：菜单/提示共用真实挂载资格，宿主仅列当前会话/挂载read批准画布；读取前后核实例与授权指纹、分页同绑定，撤权/卸载/迟到拒绝。引用不增edit/control、不开放file，精确ID交canvas_api_inspect detail；原内置节点/素材协议、@及/保持，方法/hash/反例/包核同步。

- Seedance样片按[ADR-0128](docs/adr/0128-seedance-drafts-and-exact-source-finalization.md)：标准2.5参数内成片/样片单选默认成片，样片固定480p并记忆成片分辨率；仅真实样片输出显示徽章。有效期取供应商created_at，Model Link/ByteDance7天、BytePlus按官方7/14天，未知不猜。历史成片沿精确原task/asset/EP/Key与输入，新任务同节点、不覆盖原样片；仅发送draft_task及成片允许字段，不重签/送审原参考。受理/派发/POST前核到期，原requestId恢复，不自动重派；对外API生成仍关闭，不改图/DDL/历史身份。

- 对外画布能力按[ADR-0127](docs/adr/0127-shared-canvas-api-and-scoped-external-operators.md)：客户根预设局部挂载canvas-api-preset与随包Skill，真实scope/实例/挂载和用户read/edit批准取交集，内外同源命令投影及kernel。仅三类生成草稿、标题/位置及未选模型草稿prompt/真实引用；无生成/删除/任意文件/跨图复制。接纳冻结精确WorkGrant、指纹/hash与批准版本，排队及Worker最终同步守卫复验；正常结算释放control保留批准，接管同步暂停edit/增epoch/取消画布任务与问题，不取消客户根其他工作，不按普通消息/10秒恢复。权限看approvals具体canvasId，activeOperationCanvasId及旧activeCanvasId仅活动批次，null不推断授权/GUI；effectivePermissions按真实read/edit/catalog作摘要，状态语义入契约指纹与Skill。unknown写关闭，仅查原mutation/hash，不重派；副sidecar不改图/DDL/历史。UI由真实host-operation/runtimeExecutor事件共用水印/跟随/高亮/光标，读取不伪造child，重连不执行。维护capabilities、投影、Skill/hash、反例检查、包内核验与[接口指南](docs/canvas-api.md)一起更新。

- Agent跨画布引入按[ADR-0125](docs/adr/0125-scoped-agent-cross-canvas-media-import.md)：main用canvas_media_catalog按真实源ID分页只读取选择元数据；executor canvas_import_media按精确items源canvasId/assetId/hash、purpose和落点复制到当前目标，不自由选源/切换。started前预检owner/ready/hash/限额/重复/异图，复制与提交复验精确授权/epoch/取消/目标CAS；原请求冻结恢复，新nodeIds/assetIds供下一批引用，阶段核全部节点。纯复制不选生成模型、不重派旧批/付费任务、不重送审；原审核继承与手动UI保持，不改图/DDL/历史身份。

- 主级画布管理按[ADR-0124](docs/adr/0124-main-canvas-cru-and-safe-switching.md)：canvas_catalog只读owner目录真实ID/revision，canvas_open新建/按ID打开同会话切换，canvas_update仅已打开受控画布rename/move，删除禁用；节点写入仍executor。同根切换释放旧图并增epoch、撤旧子级写权限/模型/静音，不取消主级或重派任务；不同根busy与真实用户交接保持。创建前检查原控制/取消，原operationId回执优先；control.mode=agent代表成功，presentation.deferred仅界面延迟，不以此重复建图或要求手动切换，不改图/DDL/历史身份。

- 物品资产按[ADR-0123](docs/adr/0123-prop-necessity-selection-before-asset-generation.md)：assets先用propPlan筛必要性，普通一两次物品交分镜描述、陈设随场景；跨不同片段反复出现且需同件外观才独立，标志/关键剧情/真实用户指定可有据例外，同段切镜不凑次数，未知不猜高频。主级复核后仅入选且确需新图的条目进新节点阶段，筛掉项不报缺图、不缩已启动目标。正式assets物品规格带propRefs、执行prop-multiview带propRef及精确artifactIds，宿主派发前/实际写入核有效条目/文件/授权；原用途省略不绕过，普通编辑保持，不加工具/图/DDL/历史迁移或自动生成。

- 阶段按[ADR-0122](docs/adr/0122-goal-based-stages-and-continuous-internal-work.md)：主级canvas_stage声明用户完整目标/必交清单，分批保存、专业返回、跨角色复核及部分节点只record进度，允许阶段内继续补派；不按角色/工具/批次结束。真实成果身份/类型/数量、原文件与当前节点核验齐全且活动为零才finish completed；真实缺用户输入/点击、无法推进、用户暂停分别needs-user/blocked/paused，部分失败不称完成、不逐批final。所有本阶段已准备节点一次交生成，父图/覆盖/认可前置不绕过。旧记录兼容、未完成原阶段续作，原批/付费任务不重派，不改图/DDL/历史身份；替代0117/0120/0121逐批结束要求。

- 派发与选型按[ADR-0121](docs/adr/0121-model-confirmation-lifetime-and-dispatch-preflight.md)：同根同画布人工接管/生成交接保留有效模型确认和图片用途，只取消待答问题，epoch/无声授权与旧子级写权限仍撤销；换画布/卸载/主动换型/配置能力变化仍失效。主级派发前只读核模型/用途/参数/真实引用/修订，缺确认主级解决，原key/input先查回执，新批通过预检后才记started/启动子级；普通编辑/草稿保持，提交继续复验。子级原inspect只读当前范围及modelPlanValid，不更新旧计划、不自选/恢复撤权。零成果失败不结束阶段，部分成果仍原卡片final；并行只核自身commands，不重派旧/付费批次，不改图/DDL/历史身份。

- 子级执行按[ADR-0120](docs/adr/0120-child-compaction-work-units-and-reasoning-sync.md)：七类子预设隔离压缩，推理强度在派发/每请求随主级最新选择同步，默认清旧值，不降档。长专业任务workUnits最多12个有序小单元，同原运行批次保存并核回执；全批最多2次续接max-tokens或有新保存的partial，连续2次无保存/真实错误/无效格式/取消停。原授权及同批已存成果可读，当前实例读范围独立，累计只审计；保存身份/认可不改。execution保留逐次stopReason/code和原childId，胶囊仅整批最终完成；内部单元不跳过0117关键阶段。重启/旧批次/执行者commands/付费生成不自动重派，不改图/DDL/历史身份。

- 执行交接按[ADR-0119](docs/adr/0119-execution-admission-and-scene-preflight.md)：只把省略canvasId与本批受控ID视为等价，写入/回执沿原commands形态，跨画布和其余创作字段仍精确拒绝；报错给差异字段不泄露值。新派发前只读场景预检与写入共用条件，细节用独立detail条目，父图/七项覆盖缺口先处理；普通分支独立，补区不循环阻塞。主级核真实failures/code与回执，不凭summary认定全参数合规或反复换ID/删字段探路，不扩工具/资料权限、不重放旧批次，不改图/DDL/历史身份。

- 父子场景按[ADR-0118](docs/adr/0118-parent-scene-provenance-and-panorama-coverage.md)：assets保存scenePlan最少共享父级，contained子房间仍可21:9全景。父图实际成功出图、assets/review前一步真实看图并保存四周/顶底/接缝七项sceneCoverage后才派生普通子场景；缺区coverage-supplement可先引用真实父图补区，再重新检查。sceneRef与真实references/token同次保存，执行者明确获授计划/覆盖；来源核原成功task-snapshot与creative-scenes独立意图，不信当前连线/最新图。布局依据与隐藏区明确，专业完整不自动认可，阶段按0117；不改图/DDL/旧任务/成果身份，不自动生成/裁图。

- 多视图与场景全景按[ADR-0116](docs/adr/0116-multiview-assets-and-panorama-model-requirements.md)：人物/物品资产默认16:9同身份多视图；场景21:9四周加顶底覆盖，720°不是投影保证，缺区明确。选型/正式assets规格声明imagePurposes，动态过滤真实比例，混合须满足全部；commands的imagePurpose与size同核，默认采用真实比例预设，旧用途/错误比例不绕过。细节从用户认可真实全景references/token派生，分阶段检查；视频按预算保留必要全景/相关局部，多视图板无格内ID。不自动生成/裁图、猜隐藏区或改图/DDL/历史身份。

- 阶段成果展示按[ADR-0117](docs/adr/0117-stage-reply-boundaries-without-consent-gates.md)：专业/文档/执行关键阶段完成后展示原位置成果卡片并final结束，宿主仅拦同轮下一阶段和阻塞问题。下一条真实用户消息正常接续，不强校验同意措辞、阶段ID/序号或原角色原成果；旧creative_stage_reply仅兼容说明。提问/暂停按内容理解，修订再次结束展示；不自动认可，不改变模型选型/精确执行/TTS/无声权限。预览校验原工作区文件hash并打开右侧原生文档，预览缺口不阻止对话，不重渲染、不迁移图/DDL/历史身份。

- Agent空间暂停与大回执按[ADR-0114](docs/adr/0114-suspended-agent-space-and-bounded-handoffs.md)：注释页面浮卡/准备入口并保留实现、胶囊/日志/光标，暂停0100相关展示。保存/交接短元数据与800字摘要，正式成果优先原文件；正文按2000单位分页，整份大回执超过8KiB用root/project/task精确引用，专业/执行者须本批handoffRefs。主级及全部下游结束后延迟清理，失败/中断/未读24h，活动不清理、正式成果不删除。自然阶段约4–6k字保存检查点，续接原已结束批次的真实缺口；保留子max-tokens/无效格式/实际错误码，不猜主输入超限，不恢复隐藏思考、不重派旧/付费任务，不改图/DDL/历史身份/认可。

- 框选送审与展开收起按[ADR-0113](docs/adr/0113-selected-media-batch-review-and-stack-collapse.md)：顶部原按钮组按真实下载清单去重并冻结，供应商/路径确认后逐项入原队列；通过/处理中/未知跳过，失败沿原任务/组，丢失回执保留原requestId，部分失败不重复已接收项。关闭/隐藏/撤权停止未发项，空历史不回退；任意展开卡片和框选覆盖层均可收起原节点，覆盖层不猜assetId，不改权限/图/DDL/身份。

- 节点右键按[ADR-0112](docs/adr/0112-node-context-actions-and-review-status.md)：保留原按钮/复制，加入对应媒体与堆叠操作；冻结具体nodeId/assetId，核对真实输出，空历史不回退旧素材。审核按当前配置供应商分别显示，通过/处理中禁用，失败沿原任务确认重试，未知先核对；不在菜单点击时直接提交、不改变原权限/图/DDL/身份。

- 图片/视频画面双击按[ADR-0111](docs/adr/0111-consistent-media-double-click-preview.md)：资源、单份生成、同批堆叠与提交历史均捕获事件打开实际素材原文件模态，阻止原生画布双击缩放；标题仍改名、播放/进度控件独立，显式定位保持，不改图/DDL/媒体/任务。

- 跨画布素材按[ADR-0110](docs/adr/0110-cross-canvas-independent-media-import.md)：向上上传菜单、目录多选和底部路径徽章；按具体assetId/hash复制新节点/素材/对象，统一uploaded媒体，无生成输入/源连线/任务。仅当前供应商资源域且同hash的active Seedance记录独立继承本地身份，官方assetId/groupId保留，不重新送审。原requestId冻结清单/存储/落点可恢复，一次图事务完成；源与目标owner及手动接管守卫保持，不改图/DDL或同画布剪贴板。

- 消息协同胶囊按[ADR-0109](docs/adr/0109-inline-agent-dispatch-capsules.md)：仅子级角色名、原正面工作视频循环和状态图标，无点击入口；按原tool/call锚点即时插入，结果/SSE/历史恢复不移到头尾。工作用Thinking Orbs weaving（libraries Agent planning），完整父回执才完成对号，部分并行/失败/中断/未知不改成功；共享已准备资源与原倍速，离屏/后台/减少动态暂停，不改浮动Agent空间/图/DDL/历史身份。

- 先选模型的创作与模型族提示词按[ADR-0108](docs/adr/0108-model-first-planning-and-family-prompt-skills.md)：正式shots前确认视频模型，assets生图规格前确认图片模型；独立故事/外观概念可先做。能力动态读取当前已配置型号与同源校验，不维护Markdown数值表；宿主按所选族自动加载提示词Skill并绑定真实批次，换型/能力变化阻止过期保存与交接。叙事镜头与生成片段分开，同场连续且必要参考并集合法优先一次生成，必须拆分说明原因，不强制上限；新增型号沿正常接入，新族同步方法/权限/反例和来源，图/DDL/历史身份不迁移。

- 失败任务诊断按[ADR-0107](docs/adr/0107-scoped-task-diagnosis-and-fresh-conversation.md)：“询问 Agent”仅failed/save_failed，列表与详情共用全新无限画布会话流程，旧预设/草稿保持。主级只读工具按最新真实用户精确taskId及宿主可访问任务授权，不接管画布、不读凭据/提示词/媒体、不自动重试；三类结论有证据，插件问题反馈地址由宿主固定。

- Agent 能力按[ADR-0104](docs/adr/0104-agent-skills-and-host-authority.md)三层设计：角色提示词只保留身份/职责/协作与硬边界；专业方法按本角色本批Skill加载；读写由宿主身份、资源授权及精确工具权限控制。以后新增子Agent或增加能力必须一起维护AGENT_CAPABILITIES、Skill触发/必备/随包哈希、restrict/guard、授权及反例检查和文档，不以提示词或加载Skill自动扩权。导演/序列/画面归shots细分Skill；视频声音默认开启，仅真实用户明确无声且宿主绑定精确目标才可false，无音色/无音频参考/独立TTS不构成静音依据。执行者仍只按精确清单，图/DDL/历史任务与成果身份不迁移。参见[治理Skill](.trae/skills/agent-capability-governance/SKILL.md)。

- Agent 空间同角色展示按[ADR-0103](docs/adr/0103-agent-space-one-figure-per-role.md)：展开办公室和缩小站台均每角色一个形象，无论多少真实并行实例；任一本轮成员实际工作就保持工作，部分结束不重启工作循环，不同角色分别保留。原日志和逐实例画布光标不合并，交接按真实成员映射到稳定角色形象，不重播历史，不改任务/图/DDL。

文档类型：操作指南；负责人：项目维护者 / 开发执行者；最近核对：2026-12-04。

本文件供后续开发执行者进入仓库时读取。完整规则以 [ADR-0021](docs/adr/0021-local-update-and-package-retention.md) 为准，具体操作见[运行指南](docs/operations.md)。每轮修改完成时核对；目标环境、检查或保留规则变化时同步更新。

- 版本改动说明统一维护在[更新记录](docs/changelog/README.md)，按版本从新到旧追加并保留历史说明；主 `README.md` 只保留更新记录链接。

- FishTTS按[ADR-0126](docs/adr/0126-fishtts-audio-reference-only.md)：ModelLink仅接受一份真实参考音频和真实reference_text，prompt为新朗读文字，无媒体token，不填写/发送reference_id。节点始终开放音频输入，缺音频/原文提交前拒绝；旧ID仅历史读取，不迁移图/任务。voice暂时禁用，新派发目录移除、宿主绑定/预设请求拒绝，无业务工具/Skill注入；内部角色/文件/历史身份保留。主级协调参考音频和精确TTS数量授权，audio规格，不下载样音、不猜转写；播放器只读原任务不自动播放/重生成。替代0091的ID查找/试听分支，视频有声默认和静音权限保持。

- 每轮修改完成且必要检查通过后，主动完成版本更新、构建、打包、本地插件安装、Harness 重启和加载核验，再交付给用户；不要停在“源码已修改”或让用户重复手动安装。
- 当前已授权目标为本机 Harness `web` profile、`http://127.0.0.1:3080`。沿用既有配置，不重复初始化 profile；默认不操作5173开发实例。
- Agent分工按[ADR-0086](docs/adr/0086-creative-projects-and-scoped-canvas-executor.md)：主级统筹/用户决定，专业子级读取资料与保存成果，同级canvas-executor为Agent节点写入口，宿主持有精确清单、根身份、CAS/epoch、幂等与任务；不把小说改编固化成专用管线。原文与成果使用独立sidecar，保持存量CanvasGraph/DDL。
- 并行画布执行按[ADR-0101](docs/adr/0101-parallel-canvas-executors-and-observed-cursors.md)及[ADR-0102](docs/adr/0102-independent-create-default-dispatch-and-small-cursors.md)：canvas_execute对已确定且无本批引用/锚点依赖的多个新建节点默认自动分给最多4个真实实例，共用已有只读参考允许并行；明确顺序用executionMode=serial，单项/混合/本批依赖保持顺序，其他独立任务主级用canvas_execute_parallel。原批次key和输入先核对回执，不重派旧/失败/中断批次；实际回执按原命令顺序返回。共享节点/上游/素材写冲突排队，dependsOn只启动已完成前置分支；每作用域maxConcurrentAgents默认4、范围1–4，专业和执行共享。普通编辑仅在相关资源指纹未变时重基，提交前重验精确授权与epoch，付费生成保持原快照。光标只给实际canvas-executor、只在所属画布内，使用用户指定SVG和13×15半尺寸屏幕盒、四实例四色，真实事件只读投影；各实例结束独立移除，重连/后台恢复不重播，不改图/DDL/成果或Agent空间原动作。
- 成果交接按[ADR-0088](docs/adr/0088-saved-artifact-handoff-and-independent-identity.md)：批次taskId与新成果artifactId分开，已保存成果按实际回执核验并复用；旧全文结果先匹配本批次成果，未匹配才另存独立ID。不得重新渲染已保存文件、重置认可或改写历史混用ID；长标题须保留完整UUID和扩展名。
- Agent参考准备按[ADR-0089](docs/adr/0089-agent-reference-generation-and-prompt-mentions.md)：有素材的视频优先参考生成；create/update通过references与prompt的`{{asset:UUID}}`同次保存真实边和@标签，逐项说明用途。首尾帧参数不代替连线；交接核对完整参数与实际引用，不自动修补历史图或重提生成。
- 视频一致性按[ADR-0090](docs/adr/0090-model-aware-video-consistency-references.md)：以所选模型referenceLimits按镜头规划分镜/人物/场景/道具/适用音色；不支持音频则跳过音色。参考生视频核对派生素材当时的原始依赖，必要原图直接连入；无关依赖仅按主级精确排除原因和交接回执处理，不猜用途或自动连线。
- 可视化展示Agent运行与协作状态的功能正式命名为“Agent 空间”，命名与只读对接按[ADR-0093](docs/adr/0093-agent-space-name-and-integration-boundaries.md)，日志按[ADR-0087](docs/adr/0087-visible-agent-collaboration-journal.md)。界面按[ADR-0100](docs/adr/0100-agent-space-upper-left-card-and-working-podiums.md)：对话左上真正悬浮，无独立白框；展开/缩小按钮右上跨边，不占内容；发送默认展开，缩小展示实际工作Agent的正面站台，无工作者时主级单人正面待机；正常最终回复自动缩小，不显示任务文字/摘要；替换旧入口及气泡，不新开协作页签。0.2.140移除整行和左侧分栏占位，尺寸及展开标记只写自建absolute seat，保持原生正文/输入框完整宽高、class/style/dataset、scroll直接子级、宽度偏好和控制柄，不增加测量或改上游。延续已认可9项正面原片及透明循环，M09待机1.0倍、M10与专业09工作；旧播放中断不隐藏已恢复视频，后台/不可见/减少动态仍暂停。选择预设先确认，确认后Solving与“资源加载中”真实百分比，取消恢复原选项/默认项。沿已授权web / 3080检查、安装和重启，成功前保留0.2.139回退。卡片共享root只读日志，公开过程/实际回执/主级接续/用户认可分开；观察/重连/恢复不得执行、夺权、改图，不捕获隐藏思维/原文/凭据，派生activity不持久化，正式命名不迁移机器键/存量数据。
- 版本、包内文件和实际安装内容必须匹配；检查失败先修复，不安装失败候选。使用现有 `npm run check` 和产物核验管线。
- 缩小空集合延续0.2.139：主级单人M09正面待机1.0倍、working=false；停止/异常/未知不改为成功完成，展开原失败动作与恢复后实际工作者保持，原素材不重新处理。
- 长时媒体恢复按[ADR-0095](docs/adr/0095-long-lived-media-url-recovery.md)：失败组件保留共享订阅，按可见资源换签；每轮一次强制刷新，确认加载成功或页面 / 网络 / 视口恢复后开放新轮次。换签保留旧图和播放状态，内部revision不持久化。
- 可见性按[ADR-0096](docs/adr/0096-latest-element-visibility-notifications.md)统一使用observeVisibility，取当前元素时间最新的通知，忽略旧批次 / 已清理回调；保持各入口rootMargin与暂停策略，不新增布局测量或改固定上游源码。
- 堆叠尺寸按[ADR-0097](docs/adr/0097-stack-size-from-top-media.md)跟随最上层媒体，按节点 / assetId共享临时解码尺寸，节点边界和历史编辑锚点同步；不写回素材、图或任务，不按历史最大尺寸缩放当前首图。
- Agent 空间办公室动作按[ADR-0098](docs/adr/0098-agent-space-motion-and-preparation.md)，倍速按[ADR-0099](docs/adr/0099-agent-space-per-action-playback-rates.md)：待机1.0倍，M08主级招呼1.2倍，V07视觉资产右行走与R07审查右行走先1.6倍，其余动作1.8倍；对应移动速度与视频时间同步换算，转身不继承步态例外。全部素材与首帧提前准备后同步播放；闲置/失败/待认可使用对应动态循环，专业交接真实走近、转身、手心递交并返回，主级回原位恢复右向。缺动作不以静态平移、镜像或远距飞文件代替；38条补充原片统一一批交接，素材在agent_team/motions。独立Demo保留，插件候选仅按真实root→child / child→root公开链路展示，不猜专业间交接。
- 更新前备份 profile 配置，仅正常停止已核实的目标进程。保持画布、媒体、模型、凭据与任务身份；不得扩大为清空数据或重新提交生成任务。
- 每轮更新成功后，根目录只保留最新已安装且已核验的 `dsh-canvas-<version>.tgz`。新版本核验成功前保留上一可用包用于失败回退，成功后清理过期包。
- 临时脚本、日志、调试回执和备份放工作区外的受限临时目录；不得输出认证链接或密钥。源码与必要产物身份清单留在项目中。
- 浏览器视觉和交互由用户手动验收；自动化检查和HTTP加载核验不能代替人工结果。
- 画布文字默认禁止选中；原生输入框自动开放，自定义复制区域使用 `data-dc-text-selectable="true"`，新增画布portal接入公共作用域。按 [ADR-0060](docs/adr/0060-canvas-text-selection-opt-in.md)维护，不逐组件补禁选，不关闭节点框选。
- 新增可创建节点类型须维护统一 `CREATABLE_NODES` 注册与工厂，同时核对底部添加栏、空白右键菜单、输出端点拉到空白的菜单；默认参数、模型输入校验、渲染 / 编辑及三个入口专项一并维护。按 [ADR-0066](docs/adr/0066-shared-node-creation-entrances.md)执行，拉线创建节点与引用边必须同次保存。
- 新增或替换插件 Loading 前，按 [ADR-0046](docs/adr/0046-dependency-backed-whole-node-loading.md) 询问用户选型；用户已明确指定时不重复询问。任务使用 Thinking Orbs / Beam，媒体文件加载按 [ADR-0061](docs/adr/0061-dependency-backed-media-pixel-loading.md) 使用 ImageGeneration；固定源码 / 许可 / 哈希和按效果着色器修复按 [ADR-0094](docs/adr/0094-fixed-img-fx-source-and-specialized-media-shaders.md)，直接使用上游并跟随 Harness 主题，以不同样式表示阶段，不显示状态文字。
