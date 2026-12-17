# qr2link · 网页二维码转链接

油猴（Tampermonkey）脚本。自动扫描网页上的二维码，把里面的**百度网盘等分享链接**直接还原成可点击链接，不用再掏手机扫。

专治这种页面：游戏/资源站把网盘链接做成二维码，还藏在「百度盘下载」弹窗的 Tab 里。

## 安装

1. 安装 [Tampermonkey](https://chromewebstore.google.com/detail/tampermonkey/dhdgffkkebhmkfjojejmpbldmpobfkfo)（篡改猴，Edge 商店同样可用）。
2. Chrome 138 及以上必须在 `chrome://extensions` 里打开 **开发者模式**，并在 Tampermonkey 的「详情」里打开 **允许用户脚本**，否则脚本不会运行。
3. 选一个能打开的地址安装（打开后 Tampermonkey 会弹安装页）：

国内镜像（推荐，无需代理，实测直连可用）：

```
https://gh-proxy.com/https://raw.githubusercontent.com/zt19900220/qr2link/main/qr2link.user.js
```

备用镜像：

```
https://ghfast.top/https://raw.githubusercontent.com/zt19900220/qr2link/main/qr2link.user.js
```

GitHub 原始地址（需能访问 GitHub）：

```
https://raw.githubusercontent.com/zt19900220/qr2link/main/qr2link.user.js
```

首次运行时 Tampermonkey 会询问是否允许跨域请求，选**总是允许**——脚本要靠它去重新拉取跨域托管的二维码图片。

## 国内网络说明

- 安装入口优先用上面的 `gh-proxy.com` 镜像，返回 `text/plain`，浏览器里打开就会触发油猴的安装页。
- 脚本头里的 `@updateURL` / `@downloadURL` 已经指向 `gh-proxy.com` 镜像，所以在不挂代理的情况下油猴也能正常检查和拉取更新。
- 镜像站属于第三方公益转发，偶尔会抽风或被墙。真遇到镜像失效：换 `ghfast.top` 那条，或者从仓库页面进文件点右上角 **Raw**，或者把脚本头里两条地址手工改回 `raw.githubusercontent.com`。

## 使用

- 右下角常驻 **QR 悬浮球**，可拖到任意位置（位置会记住）。点一下展开/收起结果面板，红底数字是识别数量。
- **自动扫描**：页面加载 1.2s / 2.5s / 5s 各扫一次；之后只要页面有节点变化、class/style 变化（弹窗弹出、展开二级菜单、切 Tab），或你在页面上点了任何地方，都会在 0.45s / 1.4s / 3s 补扫。
- **页面上有红色数字角标**，1、2、3 按页面自上而下编号，和面板里的序号一一对应；面板里还有二维码缩略图和抓取到的原文标题（比如「XX破解版 v1.3 百度网盘」）。
- **复制链接**：复制出的是拼好提取码的完整链接（`...&pwd=8848`），粘到地址栏直接进。
- **定位**：滚动到页面上对应的那个二维码并红框高亮 1.6 秒。
- 油猴菜单里还有「立即扫描本页二维码」和「显示/隐藏识别面板」。

## 采集范围

只采集网盘类链接，**微信公众号 / 微信二维码直接丢弃，不显示也不占序号**：

> 百度网盘、夸克、UC、阿里云盘、123 云盘、蓝奏云、天翼云、腾讯微云、115、彩云、城通、坚果云、PikPak、飞书文件…

分类标签：`网盘`（置顶） / `链接`（其它 http 链接） / `文本`（二维码里是纯文本）。

## 实现要点

- 识别引擎优先用 Chrome 自带 `BarcodeDetector`，不可用时按 jsdelivr → cdnjs → 360 → unpkg 顺序拉取 jsQR 兜底。
- 小图自动放大约 4 倍再识别，`inversionAttempts: 'attemptBoth'` 兼顾反色二维码。
- 跨域图片画布被污染时，改用 `GM_xmlhttpRequest` 取原始字节重画一张干净画布。
- 缓存按**内容**而不是按元素：图片按地址、canvas 按 16×16 内容指纹。这样同一个 `<canvas>` 被重绘成新二维码时不会命中旧缓存。
- `MutationObserver` 用节流而非防抖，避免页面持续动画把扫描饿死。
- 二维码生成器（goqr/qrserver 等）的图片，像素解码失败时直接从地址的 `data` 参数里读取原始链接兜底；懒加载图片的真实地址会从 `data-src` 等属性里取。
- 图片还没加载完不记失败，后续扫描会重试。

## 更新

脚本头里的更新地址（当前指向国内镜像）：

```
// @updateURL    https://gh-proxy.com/https://raw.githubusercontent.com/zt19900220/qr2link/main/qr2link.user.js
// @downloadURL  https://gh-proxy.com/https://raw.githubusercontent.com/zt19900220/qr2link/main/qr2link.user.js
```

Tampermonkey 会定期检查这两个地址；也可以在 TM 管理面板点「检查更新」，或重新打开上面的安装链接覆盖安装。

自己改代码时：改完把 `@version` 加一个版本号再提交，TM 才会判定为更新。

## 已知限制

- 二维码里放的是跳转短链时，脚本只能还原那串短链，点进去还要再跳一次。
- 需要微信授权/App 打开的码，解出链接后仍受对方限制。
- 站点用干扰图案、旋转或动效二维码时识别率会下降，这时可以试「重扫」或换用别的解码扩展。

## 版本

- **1.5.0** 生成器图片从地址参数直读链接兜底；懒加载 data-src 识别；未加载完的图片不记失败、后续重试
- **1.4.1** 更新地址改走国内镜像 `gh-proxy.com`，不挂代理也能自动更新
- **1.4.0** 移除公众号/微信采集；缓存改为按内容；点击三拍补扫
- **1.3.0** 弹窗/折叠层显示也能触发补扫；canvas 内容指纹；网盘类置顶分类
- **1.2.0** 常驻悬浮球；`MutationObserver` 自动补扫
- **1.1.0** 页面序号角标、缩略图、原文标题、定位
- **1.0.0** 基础识别与结果面板

## 免责

个人自用脚本，无任何担保。仅用于把公开页面上的二维码还原成明文，不做破解、不绕过任何访问控制。
