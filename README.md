# Base WhatsApp Bot

Base Bot created by Nel.

Features:
- QR login or pairing code
- .menu, .owner, .sticker, .speedtest

## Install
1. Install dependencies:
   ```bash
   npm install
   ```
2. GO to `.env` and set:
   ```bash
   USE_PAIRING_CODE=false
   PHONE_NUMBER=6281234567890
   OWNER_NUMBER=6281234567890
   ```
3. Start:
   ```bash
   npm start
   ```

## FFmpeg
Video stickers use ffmpeg. This project already bundles `ffmpeg-static`, so you do not need to install ffmpeg separately. If you want system ffmpeg anyway:
- Windows: install via winget `winget install Gyan.FFmpeg`
- macOS: install via Homebrew `brew install ffmpeg`
- Linux: install via apt `sudo apt install ffmpeg`
