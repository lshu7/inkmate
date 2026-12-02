# 曹全碑书法陪练技能包

这套配置让支持图片理解的 AI 直接接收原始练字照片，先识字确认，再按《曹全碑》的可见书风逐字评价。无需模板、角标、网页预处理或 API 网关。

## 最快使用

不创建智能体也可以：打开 [platforms/universal-prompt.md](platforms/universal-prompt.md)，复制整段提示词，和练字照片一起发给 ChatGPT、豆包或其他支持看图的 AI。

## 推荐安装

### ChatGPT

按照 [platforms/chatgpt-custom-gpt.md](platforms/chatgpt-custom-gpt.md)：

1. 创建一个自定义 GPT；
2. 开启图像理解和 Data Analysis；
3. 粘贴 Instructions；
4. 上传 `knowledge/` 中列出的知识文件；
5. 在预览中上传真实练字照片测试。

### 豆包

按照 [platforms/doubao-agent.md](platforms/doubao-agent.md)：

1. 创建“曹全碑书法陪练”智能体；
2. 粘贴角色设定；
3. 上传量表、风格指南、字表和参考图册；
4. 直接向智能体发送练字照片。

普通豆包智能体已足够完成首版。只有需要固定多阶段流程和团队分发时，再参考 [platforms/coze-workflow.md](platforms/coze-workflow.md) 使用扣子。

### Claude Code

项目已安装 `.claude/skills/caoquanbei-critic/SKILL.md`。在项目内可输入：

```text
/caoquanbei-critic /path/to/practice-photo.jpg
```

或直接上传图片后说“按曹全碑风格点评”。

## 文件说明

```text
core-instructions.md                    平台无关的核心规则
knowledge/rubric.md                     30/30/20/20 评价量表
knowledge/style-guide.md                曹全碑可见书风与常见偏差
knowledge/output-format.md              识字、单字评价和整页总结格式
knowledge/photo-guide.md                照片不足时的重拍建议
knowledge/caoquanbei-character-index.csv 519个唯一字、840次出现的位置索引
knowledge/caoquanbei-full-text.txt       849字全文
knowledge/caoquanbei-atlas.pdf           15页、840字原碑参考图册
platforms/chatgpt-custom-gpt.md          ChatGPT 配置
platforms/doubao-agent.md                豆包配置
platforms/coze-workflow.md               扣子工作流方案
platforms/universal-prompt.md             任意视觉 AI 可直接使用的提示词
platforms/claude-code/SKILL.md           Claude Skill 分发版
```

## 关键质量规则

- 先识字，后评价；中低把握字先让用户确认。
- 不根据《曹全碑》原文顺序猜看不清的字。
- 字符索引命中只表示碑文中出现过，不等于 AI 已看见对应原碑字图。
- 只有当前上下文确实呈现可靠参考图时，才能声称精确同字对照。
- 原碑没有的字也可以评价，但必须标明是“曹全碑整体风格评价”。
- 静态照片不能证明笔顺、中锋/侧锋运行、提按节奏和运笔速度。
- 21–50字先确认识字，再分批评价，避免一次输出过长并放大误识别。

## 参考图册说明

`caoquanbei-atlas.pdf` 是补充资料。不同平台对知识库中 PDF 图片的处理不同：

- 平台确实把对应页面作为可见图像提供给模型时，可以做同字对照；
- 只检索出文字标签、没有显示字图时，只能确认“该字是否收录”，不能做精确图像比较；
- 图册中的断裂、缺墨和噪点是拓本残损，不是练写目标。

运行以下脚本可从 `public/data/` 重新生成图册和索引：

```bash
python skill-pack/tools/build_atlas.py
```

## 验收清单

用真实照片检查：

- 横排、传统竖排阅读顺序是否正确；
- 格线和印刷范字是否被忽略；
- 不确定字是否停下确认；
- 用户纠正后编号是否保持不变；
- 碑中没有的字是否明确标成风格评价；
- 是否避免从静态图断言笔顺和运笔过程；
- 建议是否具体到部位、方向和下一遍动作。
