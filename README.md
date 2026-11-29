# 阿瓦隆

多人在线阿瓦隆，Google 登录，Supabase 实时同步，Vercel 静态部署。

## 1. Supabase

1. 新建项目（或使用现有项目）。
2. SQL Editor 中依次执行 `supabase/migrations/0001_avalon.sql` 和 `0002_bots.sql`。已连接 GitHub 的话，也可以通过 Supabase 的 GitHub 集成自动执行 migrations。
3. Authentication → Providers → Google：开启，填入 Google Cloud 的 OAuth Client ID 和 Secret。Google Cloud 里的授权重定向 URI 填 Supabase 显示的 `https://<项目ID>.supabase.co/auth/v1/callback`。
4. Authentication → URL Configuration：Site URL 填 Vercel 网址，Redirect URLs 也加上同一个网址。
5. Project Settings → API：复制 Project URL 和 anon public key。

## 2. 填写配置

编辑 `config.js`，把 `url` 和 `key` 换成上一步复制的值。anon key 本来就是公开的，安全由数据库的 RLS 规则保证。

## 3. GitHub + Vercel

1. 把这个文件夹推到 GitHub 仓库。
2. Vercel → Add New Project → 选择该仓库，Framework Preset 选 Other，不需要 Build Command。
3. 部署完成后，把 Vercel 网址填回 Supabase 的 URL Configuration。

## 玩法

打开网址，Google 登录，输入昵称（可随时修改）和房间码，同一个房间码的人会进同一局。房主选角色后开始，大家确认身份后按“身份确认完毕”进入游戏。
