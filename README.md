# MiMo 用量按 API Key 分色

给小米 MiMo 开放平台的 **账单明细** 页面（`https://platform.xiaomimimo.com/console/usage`）加一个 DeepSeek Usage 风格的能力：

- **消费金额、Token 总消耗、请求次数** 三张图，按 **API Key 拆分成不同颜色的堆叠柱**，横轴仍是时间（月视图=按天，年视图=按月）
- **悬浮窗（v2 新增，DeepSeek 风格）**：鼠标移到某根柱子上时，顶部显示「日期 + 当天合计」，下方按颜色逐行列出当天有用量的 API Key 及其数值（仅显示用量 > 0 的 Key）
- 每张图上方有 **彩色图例**：`API Key ■ 名称 合计值`（金额显示 ¥，Token/请求显示千分位整数）
- 保留页面原有的 **合计折线**
- 每张图带 **「按 API Key 分色」开关**：关闭即恢复官方原视图（按模型拆分），偏好保存在浏览器 localStorage
- 与页面筛选器完全联动：年/月切换、API Key 多选、模型类型筛选、图表/列表切换都会自动跟随

## 安装（Chrome / Edge 等 Chromium 浏览器）

1. 打开 `chrome://extensions/`（Edge 为 `edge://extensions/`）
2. 打开右上角 **「开发者模式」**
3. 点 **「加载已解压的扩展程序」**，选择本文件夹（包含 `manifest.json` 的 `mimo-usage-by-key` 目录）
4. 打开或刷新 `https://platform.xiaomimimo.com/console/usage` 即可生效

> 需要 Chrome 111+（manifest 使用了 `content_scripts.world = "MAIN"`）。

## 使用说明

- 页面加载后，三张用量图上方会出现蓝色胶囊按钮 **「按 API Key 分色」**（默认开启）和彩色图例
- 点击按钮可在「按 API Key 分色 / 官方原视图」之间切换，刷新页面后保持上次选择
- 颜色按 API Key 固定分配（按 Key 创建顺序取色），同一把 Key 在三张图、每次打开中颜色一致
- 图例只显示当前时间段内有用量的 Key；页面上选中部分 Key 筛选时，图中也只显示选中的 Key

## 工作原理（简述）

1. 以 **MAIN world 内容脚本** 注入，可直接访问页面 JS 环境
2. 通过 React Fiber 找到每张图的 **ECharts 实例**，包装其 `setOption`
3. Hook `window.fetch`，捕获页面自己发出的 `/api/v1/usage/detail/list` 响应——该接口的每一行数据天然带 `apiKey` 维度，于是按 Key × 日期重新聚合后替换图表系列
4. 页面筛选变化、语言切换、图表/列表切换、页面刷新均可自动恢复
5. 若脚本加载晚于页面首次请求，会用相同参数自行补拉一次；`api-platform_ph` 指纹会轮换，补拉时从 cookie 实时读取

## 文件结构

```
mimo-usage-by-key/
├── manifest.json   # MV3 清单
├── content.js      # 全部逻辑（注入页面的脚本）
└── README.md
```

## 常见问题

- **图表没有变化？** 确认扩展已启用并刷新了账单明细页；打开控制台看是否有 `[mimoByKey]` 报错。
- **显示 401 / 没数据？** 说明登录态或 `api-platform_ph` 指纹失效，刷新页面（或重新登录）即可。
- **想卸载？** 在扩展页移除即可，页面不会留下任何持久化修改（除 localStorage 中的开关偏好，键名 `mimoUsageByKey`）。

## 免责说明

本插件只在本地浏览器中修改页面渲染，不上传任何数据；所有用量数据均来自你登录后官方接口的正常响应。与小米官方无关。

## ⭐ Star History

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Enoogo/mimo-usage-by-key/reposcope/assets/reposcope/star-history-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/Enoogo/mimo-usage-by-key/reposcope/assets/reposcope/star-history.svg" />
  <img alt="Star History Chart" src="https://raw.githubusercontent.com/Enoogo/mimo-usage-by-key/reposcope/assets/reposcope/star-history.svg" />
</picture>
