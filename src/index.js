const fs = require("fs");
const path = require("path");
const axios = require("axios");
const pino = require("pino");
const qrcode = require("qrcode-terminal");
const sharp = require("sharp");
const ffmpeg = require("fluent-ffmpeg");
const ffmpegPath = require("ffmpeg-static");
const {
  default: makeWASocket,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  getContentType,
  downloadContentFromMessage
} = require("@whiskeysockets/baileys");

require("dotenv").config();

const AUTH_DIR = path.join(__dirname, "..", "auth_info");
const TMP_DIR = path.join(__dirname, "..", "tmp");
const COMMAND_PREFIX = ".";

ffmpeg.setFfmpegPath(ffmpegPath);

if (!fs.existsSync(TMP_DIR)) {
  fs.mkdirSync(TMP_DIR, { recursive: true });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const bufferFromStream = async (stream) => {
  const chunks = [];
  for await (const chunk of stream) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
};

const downloadMediaBuffer = async (message) => {
  const contentType = getContentType(message);
  const content = message[contentType];
  const stream = await downloadContentFromMessage(content, contentType.replace("Message", ""));
  return bufferFromStream(stream);
};

const isImage = (message) => {
  const contentType = getContentType(message);
  return contentType === "imageMessage";
};

const isVideo = (message) => {
  const contentType = getContentType(message);
  return contentType === "videoMessage";
};

const makeStickerFromImage = async (buffer) => {
  return sharp(buffer)
    .resize(512, 512, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .webp({ quality: 80 })
    .toBuffer();
};

const makeStickerFromVideo = async (buffer) => {
  const inputPath = path.join(TMP_DIR, `video-${Date.now()}.mp4`);
  const outputPath = path.join(TMP_DIR, `sticker-${Date.now()}.webp`);
  fs.writeFileSync(inputPath, buffer);

  await new Promise((resolve, reject) => {
    ffmpeg(inputPath)
      .outputOptions([
        "-vcodec", "libwebp",
        "-vf", "scale=512:512:force_original_aspect_ratio=decrease,fps=12,pad=512:512:-1:-1:color=transparent",
        "-loop", "0",
        "-ss", "0",
        "-t", "6",
        "-preset", "default",
        "-an",
        "-vsync", "0"
      ])
      .toFormat("webp")
      .save(outputPath)
      .on("end", resolve)
      .on("error", reject);
  });

  const stickerBuffer = fs.readFileSync(outputPath);
  fs.unlinkSync(inputPath);
  fs.unlinkSync(outputPath);
  return stickerBuffer;
};

const measureLatency = async (url) => {
  const start = Date.now();
  await axios.get(url, { timeout: 10000, responseType: "text" });
  return Date.now() - start;
};

const runDownloadTest = async (bytes) => {
  const start = Date.now();
  const response = await axios.get(`https://speed.cloudflare.com/__down?bytes=${bytes}`, {
    responseType: "stream",
    timeout: 20000
  });

  let downloaded = 0;
  await new Promise((resolve, reject) => {
    response.data.on("data", (chunk) => {
      downloaded += chunk.length;
    });
    response.data.on("end", resolve);
    response.data.on("error", reject);
  });

  const seconds = (Date.now() - start) / 1000;
  const mbps = (downloaded * 8) / 1_000_000 / Math.max(seconds, 0.01);
  return mbps;
};

const runUploadTest = async (bytes) => {
  const payload = Buffer.alloc(bytes, "a");
  const start = Date.now();
  await axios.post("https://speed.cloudflare.com/__up", payload, {
    headers: { "Content-Type": "application/octet-stream" },
    timeout: 20000
  });

  const seconds = (Date.now() - start) / 1000;
  const mbps = (bytes * 8) / 1_000_000 / Math.max(seconds, 0.01);
  return mbps;
};

const runSpeedtest = async () => {
  const pingMs = await measureLatency("https://speed.cloudflare.com/cdn-cgi/trace");
  const downloadMbps = await runDownloadTest(10_000_000);
  const uploadMbps = await runUploadTest(5_000_000);

  return {
    server: "Cloudflare",
    downloadMbps: downloadMbps.toFixed(2),
    uploadMbps: uploadMbps.toFixed(2),
    ping: pingMs.toFixed(2)
  };
};

const startBot = async () => {
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  const { version } = await fetchLatestBaileysVersion();
   let pairingRequested = false;

  const socket = makeWASocket({
    version,
    auth: state,
    logger: pino({ level: "silent" }),
    printQRInTerminal: false
  });

  socket.ev.on("creds.update", saveCreds);

  const usePairing = process.env.USE_PAIRING_CODE === "true";
  const phoneNumber = process.env.PHONE_NUMBER || "";

  const tryRequestPairingCode = async () => {
    if (!usePairing || pairingRequested || state.creds.registered) return;
    if (!phoneNumber) {
      console.log("PHONE_NUMBER is required for pairing code mode.");
      pairingRequested = true;
      return;
    }

    try {
      const code = await socket.requestPairingCode(phoneNumber);
      pairingRequested = true;
      console.log(`Pairing code: ${code}`);
    } catch (error) {
      console.log("Pairing code request failed, will retry when connected.");
    }
  };

  socket.ev.on("connection.update", async (update) => {
    if (update.qr && !usePairing) {
      qrcode.generate(update.qr, { small: true });
      console.log("Scan the QR in WhatsApp > Linked Devices.");
    }

    if (update.connection === "open") {
      console.log("Bot connected.");
        await tryRequestPairingCode();
    }

    if (update.connection === "close") {
      console.log("Connection closed, retrying in 5s...");
      await sleep(5000);
      startBot();
    }
  });


  socket.ev.on("messages.upsert", async ({ messages }) => {
    const msg = messages[0];
    if (!msg.message || msg.key.fromMe) return;

    const chatId = msg.key.remoteJid;
    const text = msg.message.conversation || msg.message.extendedTextMessage?.text || "";

    if (!text.startsWith(COMMAND_PREFIX)) return;

    const [command] = text.slice(1).trim().split(/\s+/);

    if (command === "menu") {
      const reply = [
        "*BASE WHATSAPP BOT*",
        "────────────────────",
        "*Commands*",
        ".owner     - owner contact",
        ".sticker   - reply to image/video",
        ".speedtest - check speed",
        "────────────────────"
      ].join("\n");
      await socket.sendMessage(chatId, { text: reply }, { quoted: msg });
      return;
    }

    if (command === "owner") {
      const ownerNumber = process.env.OWNER_NUMBER;
      if (!ownerNumber) {
        await socket.sendMessage(chatId, { text: "Owner is not set yet." }, { quoted: msg });
        return;
      }

      const vcard = [
        "BEGIN:VCARD",
        "VERSION:3.0",
        "FN:Owner Bot",
        `TEL;type=CELL;type=VOICE;waid=${ownerNumber}:${ownerNumber}`,
        "END:VCARD"
      ].join("\n");

      await socket.sendMessage(
        chatId,
        {
          contacts: {
            displayName: "Owner Bot",
            contacts: [{ vcard }]
          }
        },
        { quoted: msg }
      );
      return;
    }

    if (command === "sticker") {
      const quoted = msg.message.extendedTextMessage?.contextInfo?.quotedMessage;
      if (!quoted) {
        await socket.sendMessage(chatId, { text: "Reply to an image/video with .sticker" }, { quoted: msg });
        return;
      }

      if (!isImage(quoted) && !isVideo(quoted)) {
        await socket.sendMessage(chatId, { text: "Only image/video is supported." }, { quoted: msg });
        return;
      }

      const mediaBuffer = await downloadMediaBuffer(quoted);
      let stickerBuffer;

      if (isImage(quoted)) {
        stickerBuffer = await makeStickerFromImage(mediaBuffer);
      } else {
        stickerBuffer = await makeStickerFromVideo(mediaBuffer);
      }

      await socket.sendMessage(chatId, { sticker: stickerBuffer }, { quoted: msg });
    }

    if (command === "speedtest") {
      await socket.sendMessage(chatId, { text: "Running speed test..." }, { quoted: msg });
      try {
        const result = await runSpeedtest();
        const reply = [
          "Speedtest Result:",
          `Server: ${result.server}`,
          `Ping: ${result.ping} ms`,
          `Download: ${result.downloadMbps} Mbps`,
          `Upload: ${result.uploadMbps} Mbps`
        ].join("\n");
        await socket.sendMessage(chatId, { text: reply }, { quoted: msg });
      } catch (error) {
        await socket.sendMessage(chatId, { text: "Speed test failed. Please try again later." }, { quoted: msg });
      }
    }
  });
};

startBot();
