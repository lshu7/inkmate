# 曹全碑书法陪练

项目的主要交付现在是一个可配置到 ChatGPT、豆包/扣子和 Claude 的视觉书法点评技能。用户直接向 AI 上传原始练字照片，不需要专用模板、黑色角标或中间网页。

## 技能包

入口：[skill-pack/README.md](skill-pack/README.md)

技能采用固定流程：

1. 检查照片是否足以评价；
2. 按自然阅读顺序编号和识字；
3. 中低置信度字先请用户确认，不拿错误字评分；
4. 按结体30%、笔画形态30%、布白20%、曹全碑风格20%逐字评价；
5. 区分“可见原碑同字对照”和“仅按整体风格评价”；
6. 输出整页共性问题和下一轮练习。

支持：

- [ChatGPT 自定义 GPT](skill-pack/platforms/chatgpt-custom-gpt.md)
- [豆包智能体](skill-pack/platforms/doubao-agent.md)
- [扣子工作流](skill-pack/platforms/coze-workflow.md)
- [Claude Code Skill](.claude/skills/caoquanbei-critic/SKILL.md)
- [任意视觉 AI 通用提示词](skill-pack/platforms/universal-prompt.md)

知识包包含评价量表、曹全碑风格指南、849字全文、840个字形出现位置和15页原碑参考图册。

## 最快试用

打开 [通用提示词](skill-pack/platforms/universal-prompt.md)，复制整段内容，连同练字照片一起发给支持图片理解的 ChatGPT 或豆包。

## 网页（备用工具）

现有静态网页仍保留在 https://lshu7.github.io/inkmate/，主要用于本地框字、编号和生成可分享的点评图。它不再是主要使用方式。

本地运行：

```bash
npm install
npm run dev
npm run build
```

网页还保留一个可选的自动 AI 模式及 [Cloudflare Worker 网关](worker/README.md)，但正式使用技能包不需要方舟 API、Cloudflare 或网页部署。

## 数据说明

- 全碑原文：849字；
- 可用拓本字形：840次出现、519个唯一字；
- 末九字“中平二年十月丙辰造”没有对应拓本字形；
- 拓本第24–26页有残损；
- 图册残损仅代表拓本现状，不应要求练习者复刻缺墨和断裂。

## 能力边界

技能只评价静态照片中可见的结构、笔画形态、布白和风格。它不会仅凭照片断言笔顺、中锋/侧锋运行、提按节奏、运笔速度、气韵或功力。只有模型当前确实看到了可靠原碑同字图时，才允许做精确同字比较。
