const path = require("node:path");
const express = require("express");
const multer = require("multer");
const NodeID3 = require("node-id3");
const sharp = require("sharp");

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const MAX_AUDIO_BYTES = 100 * 1024 * 1024;
const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
const ALLOWED_YOUTUBE_HOSTS = new Set([
    "youtube.com",
    "www.youtube.com",
    "m.youtube.com",
    "music.youtube.com",
    "youtu.be"
]);

const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: MAX_AUDIO_BYTES,
        files: 2,
        fields: 2
    }
});

app.get("/", (req, res) => {
    res.sendFile(path.join(__dirname, "page.html"));
});

app.get("/index.js", (req, res) => {
    res.sendFile(path.join(__dirname, "index.js"));
});

app.get("/style.css", (req, res) => {
    res.sendFile(path.join(__dirname, "style.css"));
});

app.get("/api/thumbnail", async (req, res, next) => {
    try {
        const { buffer, contentType } = await fetchYouTubeThumbnail(req.query.videoUrl);
        res.set("Cache-Control", "no-store");
        res.type(contentType).send(buffer);
    } catch (error) {
        next(error);
    }
});

app.post(
    "/api/embed",
    upload.fields([
        { name: "audio", maxCount: 1 },
        { name: "cover", maxCount: 1 }
    ]),
    async (req, res, next) => {
        try {
            const audio = req.files.audio && req.files.audio[0];
            const cover = req.files.cover && req.files.cover[0];
            if (!audio || !cover) {
                return res.status(400).json({ error: "Select an MP3 file and fetch a thumbnail first." });
            }
            if (!audio.originalname.toLowerCase().endsWith(".mp3") || !isMpegAudio(audio.buffer)) {
                return res.status(400).json({ error: "The selected file is not a valid MP3 audio file." });
            }
            if (cover.size > MAX_IMAGE_BYTES) {
                return res.status(413).json({ error: "The thumbnail image is too large." });
            }

            const size = Number(req.body.size);
            if (!Number.isInteger(size) || size < 128 || size > 2000) {
                return res.status(400).json({ error: "Cover size must be from 128 to 2000 pixels." });
            }
            const fit = req.body.fit;
            if (fit !== "cover" && fit !== "contain") {
                return res.status(400).json({ error: "Choose either center crop or fit inside the square." });
            }

            const image = sharp(cover.buffer, { limitInputPixels: 40_000_000 });
            const metadata = await image.metadata();
            if (!["jpeg", "png", "webp"].includes(metadata.format)) {
                return res.status(400).json({ error: "The cover must be a JPEG, PNG, or WebP image." });
            }

            const imageBuffer = await image
                .resize(size, size, {
                    fit,
                    background: { r: 255, g: 255, b: 255, alpha: 1 }
                })
                .jpeg({ quality: 90 })
                .toBuffer();

            const updatedAudio = NodeID3.update(
                {
                    image: {
                        mime: "image/jpeg",
                        type: { id: 3 },
                        description: "Front cover",
                        imageBuffer
                    }
                },
                audio.buffer
            );
            if (!Buffer.isBuffer(updatedAudio)) {
                throw updatedAudio instanceof Error
                    ? updatedAudio
                    : new Error("The MP3 tags could not be updated.");
            }

            res.set({
                "Content-Type": "audio/mpeg",
                "Cache-Control": "no-store"
            });
            res.send(updatedAudio);
        } catch (error) {
            next(error);
        }
    }
);

app.use((error, req, res, next) => {
    if (res.headersSent) {
        return next(error);
    }

    if (error instanceof multer.MulterError) {
        const status = error.code === "LIMIT_FILE_SIZE" ? 413 : 400;
        const message = error.code === "LIMIT_FILE_SIZE"
            ? "The selected file is too large (maximum 100 MB)."
            : "The uploaded files could not be processed.";
        return res.status(status).json({ error: message });
    }

    console.error(error);
    const status = error.statusCode || error.status || 500;
    const message = status >= 500
        ? "The request failed while processing the thumbnail or MP3."
        : error.message;
    res.status(status).json({ error: message });
});

app.listen(PORT, "127.0.0.1", () => {
    console.log(`MP3 cover editor listening at http://127.0.0.1:${PORT}`);
});

async function fetchYouTubeThumbnail(videoUrlValue) {
    if (typeof videoUrlValue !== "string" || videoUrlValue.length > 2048) {
        throw createHttpError(400, "Enter a valid YouTube video URL.");
    }

    let videoUrl;
    try {
        videoUrl = new URL(videoUrlValue);
    } catch {
        throw createHttpError(400, "Enter a valid YouTube video URL.");
    }
    if (
        videoUrl.protocol !== "https:" ||
        !ALLOWED_YOUTUBE_HOSTS.has(videoUrl.hostname.toLowerCase()) ||
        videoUrl.username ||
        videoUrl.password
    ) {
        throw createHttpError(400, "Only HTTPS YouTube video URLs are supported.");
    }

    const oembedUrl = new URL("https://www.youtube.com/oembed");
    oembedUrl.searchParams.set("url", videoUrl.href);
    oembedUrl.searchParams.set("format", "json");
    const oembedResponse = await fetch(oembedUrl, { signal: AbortSignal.timeout(15000) });
    if (!oembedResponse.ok) {
        throw createHttpError(400, "Could not retrieve video details. Check the URL and try again.");
    }

    const oembedData = await oembedResponse.json();
    if (typeof oembedData.thumbnail_url !== "string") {
        throw new Error("YouTube did not return a thumbnail URL.");
    }

    const originalUrl = new URL(oembedData.thumbnail_url);
    if (
        originalUrl.protocol !== "https:" ||
        !(originalUrl.hostname === "ytimg.com" || originalUrl.hostname.endsWith(".ytimg.com"))
    ) {
        throw new Error("YouTube returned an unsupported thumbnail URL.");
    }

    const maxResolutionUrl = new URL(originalUrl);
    maxResolutionUrl.pathname = maxResolutionUrl.pathname.replace(/hqdefault(?=\.jpg$)/i, "maxresdefault");
    if (maxResolutionUrl.href !== originalUrl.href) {
        try {
            return await downloadThumbnail(maxResolutionUrl);
        } catch {
            return downloadThumbnail(originalUrl);
        }
    }
    return downloadThumbnail(originalUrl);
}

async function downloadThumbnail(url) {
    const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!response.ok) {
        throw createHttpError(502, "Could not download the YouTube thumbnail.");
    }

    const contentType = (response.headers.get("content-type") || "").split(";")[0].toLowerCase();
    if (!["image/jpeg", "image/png", "image/webp"].includes(contentType)) {
        throw createHttpError(502, "YouTube returned an unsupported thumbnail image.");
    }

    const contentLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(contentLength) && contentLength > MAX_IMAGE_BYTES) {
        throw createHttpError(413, "The thumbnail image is too large.");
    }

    const buffer = Buffer.from(await response.arrayBuffer());
    if (!buffer.length || buffer.length > MAX_IMAGE_BYTES) {
        throw createHttpError(413, "The thumbnail image is empty or too large.");
    }
    return { buffer, contentType };
}

function isMpegAudio(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 4) {
        return false;
    }

    let searchStart = 0;
    if (buffer.subarray(0, 3).toString("ascii") === "ID3") {
        if (buffer.length < 10 || buffer.subarray(6, 10).some(byte => byte & 0x80)) {
            return false;
        }
        const tagSize = (buffer[6] << 21) | (buffer[7] << 14) | (buffer[8] << 7) | buffer[9];
        const hasFooter = Boolean(buffer[5] & 0x10);
        searchStart = 10 + tagSize + (hasFooter ? 10 : 0);
    }

    const searchEnd = Math.min(buffer.length - 3, searchStart + 64 * 1024);
    for (let index = searchStart; index <= searchEnd; index += 1) {
        if (buffer[index] !== 0xff || (buffer[index + 1] & 0xe0) !== 0xe0) {
            continue;
        }

        const version = (buffer[index + 1] >> 3) & 0x03;
        const layer = (buffer[index + 1] >> 1) & 0x03;
        const bitrate = (buffer[index + 2] >> 4) & 0x0f;
        const sampleRate = (buffer[index + 2] >> 2) & 0x03;
        if (version !== 0x01 && layer !== 0 && bitrate !== 0 && bitrate !== 0x0f && sampleRate !== 0x03) {
            return true;
        }
    }
    return false;
}

function createHttpError(statusCode, message) {
    const error = new Error(message);
    error.statusCode = statusCode;
    return error;
}
