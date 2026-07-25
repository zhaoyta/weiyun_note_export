# 微云笔记批量导出

Chrome 扩展：批量导出腾讯微云笔记为 TXT，并打包成 ZIP 自动下载。

微云网页端不提供笔记批量导出，本扩展在已登录的浏览器会话中拦截页面请求、模拟点击获取正文，将笔记转为纯文本后打包下载，仅供个人备份自用。

## 功能

- 滚动采集全部笔记列表（拦截页面真实请求）
- 逐条点击获取笔记详情并转为 TXT
- 打包为单个 ZIP 自动触发下载
- 导出过程显示进度；列表采集数量本地缓存
- 单条失败时写入占位文件，并生成 `_export_errors.txt`

## 安装

1. 使用 Chrome（或兼容 Chromium）打开 `chrome://extensions/`
2. 开启右上角「开发者模式」
3. 点击「加载已解压的扩展程序」
4. 选择本仓库根目录（包含 `manifest.json` 的目录）

## 使用（两步）

1. 打开并登录 [微云笔记](https://www.weiyun.com/disk/note)
2. **第一步 · 采集列表**：在左侧笔记列表中不断向下滚动，让每一页都加载出来。打开扩展弹窗可看到「已采集 x / 总数」。列表会缓存到本地，刷新后可继续累加。
3. **第二步 · 导出**：数量够了（接近总数）后，点「导出已采集笔记为 ZIP」。扩展会逐条点击笔记拦截正文并打包下载。

导出阶段页面会自动点选笔记，属正常现象；数百条可能需要较长时间。

更新扩展后：在 `chrome://extensions/` 点「重新加载」，并刷新微云笔记页。

## 说明

- 扩展**不能**自己调列表/详情接口（会返回无登录态 `-3000`）
- 列表：拦截页面真实的 `NotePageListGet` 响应并累加
- 详情：模拟点击列表项，拦截页面真实的 `NoteDetail` 响应
- 「清空采集缓存」可重置已采集列表

## 技术说明

| 项目 | 说明 |
|------|------|
| Manifest | MV3 |
| 列表接口 | `NotePageListGet`（cmd `14031`） |
| 详情接口 | `NoteDetail`（cmd `14005`） |
| 正文来源 | `item.item_htmltext.note_html_content` |
| 鉴权 | 依赖页面自身请求链路（扩展不直接伪造登录请求） |
| 打包 | [JSZip](https://github.com/Stuk/jszip) 3.x |

## 目录结构

```text
weiyun_note_export/
├── LICENSE
├── NOTICE
├── README.md
├── manifest.json
├── popup.html
├── popup.css
├── popup.js
├── page-hook.js      # 主世界：拦截接口 / 模拟点击
├── content.js        # 隔离世界：采集缓存、导出与 ZIP
└── lib/
    └── jszip.min.js
```

## 注意事项

- 请仅导出自己账号下的笔记，用于个人备份。
- 接口为微云非公开网页接口，页面改版后扩展可能失效，需自行适配。
- 登录态过期时请重新登录微云后再导出。

## 第三方依赖

- **JSZip**（`lib/jszip.min.js`）：按其自身许可证分发，详见上游项目。

## 许可证

本项目采用 [Apache License 2.0](./LICENSE) 开源。

```text
Copyright 2026 weiyun_note_export authors

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
```

如需修改版权所有者名称，请同时更新 `LICENSE` 附录与本节声明。
