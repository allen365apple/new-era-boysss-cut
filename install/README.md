<!--
最後更新：2027-01-02 21:20（台北時間）
誰幫忙的：Claude Code（Claude Opus 5.6）
修改摘要：發新版的步驟加上共用付費 API 的網址要先設好
-->

# 安裝程式

發給夥伴的版本不用安裝檔，貼一行指令就裝好；之後要更新，剪輯台打開時會自己提醒，按一下就換上（背後跑的是同一支安裝程式）。

## Mac

打開「終端機」，貼上這一行，按 Enter：

```
curl -fsSL https://github.com/allen365apple/new-era-boysss-cut/releases/latest/download/install.sh | bash
```

## Windows

打開「PowerShell」，貼上這一行，按 Enter：

```
irm https://github.com/allen365apple/new-era-boysss-cut/releases/latest/download/install.ps1 | iex
```

## 它做了什麼

1. 從這個專案的 GitHub Releases 下載最新一版（Mac 分 Apple 晶片和 Intel，Windows 是 64 位元）。
2. 用 `SHA256SUMS` 核對下載的檔案完整。
3. Mac 放進「應用程式」（不是管理員的帳號放在自己的「應用程式」）；Windows 放進 `%LOCALAPPDATA%\Programs\AIPodcastCut`，並在桌面和開始功能表各放一個捷徑。
4. Mac 另外裝上架工作台（發布檔裡有 `studio.tar.gz` 才裝）：放進 `~/Library/Application Support/episode-studio`，用 [uv](https://docs.astral.sh/uv/) 帶一份專用的 Python，放在旁邊的 `episode-studio-tools`，不動電腦上原本的。裝不起來不影響剪輯台。Windows 沒有這一步。
5. 打開剪輯台。

不需要管理員密碼。設定、草稿、下載過的語音模型都放在別的資料夾，更新不會動到。

為什麼用指令而不是安裝檔：沒有付費的 Apple／Microsoft 簽章時，從瀏覽器下載的程式會被系統擋下來；用指令下載的不會。

## 發新版

打一個 `cut-數字` 的標籤（例如 `cut-3`）推上 GitHub，`.github/workflows/partner-release.yml` 會編出三個平台的檔案、放進一則「草稿」Release。號碼要比上一版大。剪輯經驗的收件口（`AICUT_TEAM_NOTES`）和共用付費 API 的轉送口（`AICUT_SHARED_AI`）網址放在 GitHub Secret，少一個就會停下來不編。發布之前：

1. 上架工作台的程式在另一個私人專案，由人看過檔案清單和敏感掃描，才放進草稿：`scripts/add-studio.sh cut-3 studio.tar.gz`。核對過的 sha256 寫在 `install/install.sh` 的 `STUDIO_SHA256`，對不上就放不進去、也裝不起來。
2. Apple 晶片版是在 Intel 機器上編的，沒有在 GitHub 上開過。從草稿抓下來，在 Apple 晶片的 Mac 上裝一次、從舊版更新一次。

確認沒問題後把草稿發布出去，夥伴才會收到更新。

## 修改紀錄：install.ps1

`install.ps1` 整個檔只能有英數字（原因寫在檔頭），所以它的修改紀錄記在這裡。

- 最後更新：2027-01-02 04:55（台北時間）
- 誰幫忙的：Claude Code（Claude Opus 5.6）
- 修改摘要：每一步說在做什麼；失敗說原因和怎麼辦；裝好後說接下來做什麼

## 修改紀錄：scripts/ffmpeg-manifest.json、THIRD-PARTY-NOTICES.txt

這兩個檔不能放中文註解，修改紀錄記在這裡。

- 最後更新：2027-01-02 05:08（台北時間）
- 誰幫忙的：Claude Code（Claude Opus 5.6）
- 修改摘要：說明檔加上練習錄音用的語音模型，和節目配樂不在 MIT 授權裡
