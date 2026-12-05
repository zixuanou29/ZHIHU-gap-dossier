# 素材与来源说明

本作品在设计与实现中使用了以下第三方内容，均在此说明来源与授权状态。

## 数据来源

| 内容 | 来源 | 说明 |
|---|---|---|
| 示例 S-01 褪黑素回答 | 知乎用户「三花淡奶皮」在问题 [384148166](https://www.zhihu.com/question/384148166/answer/2397700485) 下的回答 | 仅用于诊断示例；原文版权归作者所有 |
| 示例 S-02 净水器回答 | 知乎用户「阿狸的学长」在问题 [398527833](https://www.zhihu.com/question/398527833/answer/1476127196) 下的回答 | 同上 |
| 示例 S-03 咖啡因回答 | 知乎用户「林近」在问题 [614951898](https://www.zhihu.com/question/614951898/answer/105139017817) 下的回答 | 同上 |
| 同题回答与外部材料 | 知乎开放平台 `content/zhihu_search`、`content/question_answers` 接口 | 通过官方 API 获取，仅展示标题、摘要、作者徽章与跳转链接，不缓存全文 |
| 需求背景 | 知乎黑客松 S3·湾区共创季 赛题说明 | 用于理解赛道「专业知识引擎」的定位 |

## 设计与代码参考

| 内容 | 来源 | 授权 |
|---|---|---|
| 玻璃质感参数（渐变叠加、双层内高光、模糊半径） | 参考 [archisvaze/glassmorphism](https://github.com/archisvaze/glassmorphism) 的实现思路 | MIT License |
| 正交网格与刻线排版 | 本项目原创，按 120px 网格系统绘制 | — |
| 五段线标识、五维雷达与转场 | 本项目原创 | — |

## 字体

页面使用系统字体栈，不打包字体文件：

- 中文：`"PingFang SC", "Microsoft YaHei", "Noto Sans SC", sans-serif`
- 等宽：`"JetBrains Mono", "SF Mono", Consolas, monospace`

## 模型与接口

| 能力 | 服务 |
|---|---|
| 站内检索 | 知乎开放平台 |
| 文字润色（模型版可选） | DeepSeek（`deepseek-flash`） |

API 密钥通过环境变量注入（`ZHIHU_SECRET`、`DEEPSEEK_KEY`、`ZHIHU_APP_ID`、`ZHIHU_APP_KEY`），不写入前端代码。

## 免责声明

本作品为参赛原型，诊断结果不构成医疗、投资或消费建议。示例回答中的观点属于原作者，本项目仅对其进行结构性标注，不评判其正确性。
