# 部署（macOS launchd 后台服务）

把查谱网页跑成开机自启的本机后台服务，端口 **6060**（`PORT` env 可覆盖）。同一局域网 / Tailscale 下，电脑、手机浏览器访问 `http://<本机IP>:6060` 即可。

> 非 macOS 用户：直接 `npm run build && npm start` 即可，本目录的 launchd 物料是 macOS 专用的可选项。

## 安全边界（重要）

本服务**无登录认证**——信任边界是网络本身：只在局域网 / Tailscale 内访问，**不要 port-forward 或反代到公网**。任何能访问到端口的人都能查谱、导入、写库。

> 例外只有一个，而且它不是把这个服务放出去：见下文[公网访客实例](#公网访客实例可选comtabstandguest--6061)——那是另一个进程，进程级只读、锁死单个角色，写接口在它里面根本不存在。**这一份（:6060）永远不上公网。**

因此 plist 默认 `-H 127.0.0.1`，**只绑环回**，对外统一走 Tailscale：

```bash
tailscale serve --bg --tcp=6060 6060    # 之后 http://<本机 Tailscale IP>:6060/ 可达
```

这样只有 tailnet 内的设备能连上。若确实要让局域网里没装 Tailscale 的设备直连，把 plist 里的 `-H 127.0.0.1` 改成 `-H 0.0.0.0`——但要清楚这等于把无认证的写库接口开放给整个局域网。

- 导入接口已加 **SSRF 防护**：`/api/import/url` 拒绝抓取内网/环回/链路本地/云元数据/Tailscale CGNAT（100.64/10）地址，只允许公网 http(s)。
- 若将来要暴露到公网，必须先在前面加一层认证（反代 basic auth / Tailscale Serve 的鉴权 / 应用层 token），不要裸奔。

## 一次性安装

```bash
# 1. 拉代码（library/ 谱库不在 git 里，需另行同步，见下）
cd /path/to/tabstand   # 项目所在目录
npm ci
npm run build                # 生成 .next 产物（含 npm run scan）

# 2. 装 launchd 服务（替换占位符为本机实际路径）
#    plist 直接用 node 二进制启动（不经 shell 脚本）。若项目放在
#    ~/Documents / ~/Desktop 等 macOS TCC 保护目录下，这样可避免 launchd
#    读取脚本被 TCC 拦截（Operation not permitted）。
NODE=$(which node)
REPO=$(pwd)
mkdir -p ~/Library/LaunchAgents
sed -e "s#__NODE__#$NODE#g" -e "s#__NODE_DIR__#$(dirname "$NODE")#g" -e "s#__REPO__#$REPO#g" \
    deploy/com.tabstand.plist > ~/Library/LaunchAgents/com.tabstand.plist

# node 升级后：homebrew 路径不变 → 只需重启服务；换了 node 安装位置 → 重跑本段

# 3. 启动
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.tabstand.plist
launchctl kickstart -k gui/$(id -u)/com.tabstand
```

验证：`curl -s -o /dev/null -w '%{http_code}\n' http://localhost:6060/` 应返回 200。

## 日常运维

```bash
# 重启（改完代码 npm run build 后）
launchctl kickstart -k gui/$(id -u)/com.tabstand

# 看状态 / 日志
launchctl list | grep tabstand
tail -f deploy/tabstand.log

# 停止 / 卸载
launchctl bootout gui/$(id -u)/com.tabstand
```

> 不要用 `launchctl unload`（已废弃，会破坏服务注册）。统一用 `bootstrap` / `kickstart -k` / `bootout`。

## 「找新歌」定时刷新（可选，**默认不装**）

推荐数据来自网易云听歌记录，是**缓存**：不刷新就会一直是上次的结果。面板上的
「🔄 刷新」按钮随时可以手动拉一次——**这是默认方式，够用**。

下面这个 LaunchAgent 是可选的加码：每周一 09:00 自动拉一次。装它之前先想清楚
一件事：**刷新会花钱**。碰上没见过的新歌要送去 OpenRouter 做曲风/语言分类，
一次全量约 $0.02，稳态（只有几首新歌）不到 $0.001，全无新歌时一次调用都不发。
金额很小，但那是按"你每周真的会去看"来算的——如果你只是偶尔翻一翻，定时任务
就是在替一个不存在的读者付费。**看得不勤就别装，手动点更合适。**

```bash
NODE=$(which node)
REPO=$(pwd)
mkdir -p ~/Library/LaunchAgents "$REPO/data/logs"
sed -e "s#__NODE__#$NODE#g" -e "s#__NODE_DIR__#$(dirname "$NODE")#g" -e "s#__REPO__#$REPO#g" \
    deploy/com.tabstand.recommend.plist > ~/Library/LaunchAgents/com.tabstand.recommend.plist

launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.tabstand.recommend.plist

# 立刻跑一次验证（正常安装时不会自动跑，RunAtLoad 是 false）
launchctl kickstart -k gui/$(id -u)/com.tabstand.recommend
tail -f data/logs/recommend.log
```

前置条件：至少有一个角色绑过网易云（`npm run netease:login`）。曲风与语言分类
需要 `.env.local` 里的 `OPENROUTER_API_KEY`，没有也能跑，只是不再剔除纯音乐、
也不再按语言过滤。

**失败不会静悄悄**：每次运行都会写 `data/reco-status.json`，网页面板直接读它。
网易云 cookie 过期时面板会显示「上次刷新失败」并提示重新扫码——这是这个定时
任务存在的前提，否则它挂掉之后你只会看到一份越来越旧、却看起来很正常的推荐。

```bash
# 停掉 / 卸载
launchctl bootout gui/$(id -u)/com.tabstand.recommend
rm -f ~/Library/LaunchAgents/com.tabstand.recommend.plist
```

## 公网访客实例（可选，`com.tabstand.guest` / :6061）

给朋友看谱用的第二个实例：**同一份代码、同一份 `library/`**，只是多两个环境
变量，跑成一个独立进程。本机 :6060 那份一行配置都不用改。

线路：`浏览器 → <你的域名>:443 → 云服务器 nginx（TLS 终止）
→ Tailscale → 本机 :6061`。和 :6060 一样只绑 `127.0.0.1`，唯一入口是反代。

### 为什么是「另起一个进程」而不是「按域名判断」

因为只读必须是**进程的属性，而不是请求的属性**。同一个进程按 `Host` 头分流，
意味着公网的写权限只隔着一个字符串比较——那个比较写错一次，代价是整个谱库。
env 开关做不到这一点：进程起来的那一刻它就是只读的，任何请求头都改不动它。

`TABSTAND_GUEST=1` 打开两道闸：

- **路由白名单**（`src/middleware.ts`）：只放行 `/`、`/song/*`、`/api/img/*`
  和几个图标，其余一律 404。是白名单不是黑名单——将来新加的路由默认关着，
  而不是默认公开、等人想起来去加禁令。注意它**不是按 HTTP 方法**放行的：
  `/api/recommend`（我在网易云听什么）和 `/api/import/search`（去外站抓取）
  都是 GET，只读不等于无害。
- **角色锁**（`TABSTAND_GUEST_OWNER`）：在 `readManifest()` 这一个收口处过滤，
  于是谱库列表、角色筛选（只剩一个 → 自动隐藏）、随便弹、下一首/随机、
  直接敲别人的谱 URL（404）、谱面图接口，全部一次性锁住。
  `/api/img` 额外查一遍：磁盘上 `library/` 仍然放着所有角色的谱，
  而那个接口收的是路径不是歌，光靠 UI 隐藏挡不住有人猜目录名。

### 安装

```bash
NODE=$(which node); REPO=$(pwd)
sed -e "s#__NODE__#$NODE#g" -e "s#__NODE_DIR__#$(dirname "$NODE")#g" -e "s#__REPO__#$REPO#g" \
    deploy/com.tabstand.guest.plist > ~/Library/LaunchAgents/com.tabstand.guest.plist

launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.tabstand.guest.plist
tailscale serve --bg --tcp=6061 6061      # 让反代所在的服务器能连到
npm run guest:smoke                        # 验边界，必须全绿
```

改完代码后两个实例都要重启：

```bash
npm run build
launchctl kickstart -k gui/$(id -u)/com.tabstand
launchctl kickstart -k gui/$(id -u)/com.tabstand.guest
npm run guest:smoke
```

**`npm run guest:smoke` 不是可选步骤。** 访客边界靠的是 middleware，而
middleware 只在「构建完 + 跑起来」之后才存在——单元测试测得到白名单数组，
测不到真正在监听那个端口的东西。这个脚本直接打真实端口，逐条断言：别人的谱
404、写接口 404、听歌推荐 404、首页不出现另一个角色。这里静默回归的后果不是
「功能坏了」，是别人的谱库或者写接口挂在了公网上。

### 关掉

```bash
launchctl bootout gui/$(id -u)/com.tabstand.guest
tailscale serve --tcp=6061 off
```

### 反代那侧（示例）

线路全貌：

```
浏览器 → <你的域名>:443
       → 云服务器 nginx（TLS 在这里终止）
       → http://<本机 Tailscale IP>:6061（Tailscale 私网）
       → 本机 com.tabstand.guest
```

1. **DNS**：`<你的域名>` A 记录 → 云服务器公网 IP
2. **Tailscale ACL** —— 最容易漏的一步。如果你的 tailnet ACL 是**默认全拦、按端口
   逐个开**，记得给云服务器节点放行到本机的 `tcp:6061`。不加的话 nginx 那侧永远
   是 502／超时，而且报错完全看不出是 ACL 拦的。
   **刻意不放行 6060**：那是完整读写实例，公网侧永远不该够得着。
3. **证书**：`certbot certonly --webroot -w /var/www/certbot -d <你的域名>`
   （先挂一个只有 :80 的 server 块过 ACME 挑战，拿到证书再换成正式配置。）
4. **nginx**：`proxy_pass http://<本机 Tailscale IP>:6061;`，其余按常规 HTTPS 反代配置。
   如果 443 入口是多个站点共用的（例如 stream 层 SNI 分流），改之前先备份。

## 谱库同步（library/ 不进 git）

`library/` 是受版权保护的扫描件，被 gitignore，需自带。迁到另一台机器的方式任选：
- `rsync -av ./library/ <user>@<host>:/path/to/tabstand/library/`
- 或直接在目标机上用网页的「导入」功能重新攒谱

同步后 `npm run scan` 刷新索引（或重启服务，build 会自动 scan）。

## 更新代码后

```bash
git pull && npm ci && npm run build
launchctl kickstart -k gui/$(id -u)/com.tabstand
```
