const image = document.getElementById("thumbnail");
const fetchButton = document.getElementById("fetchButton");
const embedButton = document.getElementById("embedButton");
const message = document.getElementById("message");
const videoUrlInput = document.getElementById("videoUrl");
const audioFileInput = document.getElementById("audioFile");
const imageSizeInput = document.getElementById("imageSize");
const cropModeInput = document.getElementById("cropMode");
const downloadLink = document.getElementById("downloadLink");

let thumbnailBlob = null;
let thumbnailPreviewUrl = null;
let downloadUrl = null;

function showMessage(text) {
    message.textContent = text;
    message.style.display = "block";
}

function updateEmbedButton() {
    embedButton.disabled = !thumbnailBlob || !audioFileInput.files.length;
}

fetchButton.addEventListener("click", async () => {
    const videoUrl = videoUrlInput.value.trim();
    if (!videoUrl) {
        showMessage("Please enter a YouTube video URL.");
        return;
    }

    fetchButton.disabled = true;
    showMessage("Fetching thumbnail...");

    try {
        const response = await fetch(`/api/thumbnail?videoUrl=${encodeURIComponent(videoUrl)}`);
        if (!response.ok) {
            const result = await response.json();
            throw new Error(result.error || "Failed to fetch the thumbnail.");
        }

        thumbnailBlob = await response.blob();
        if (thumbnailPreviewUrl) {
            URL.revokeObjectURL(thumbnailPreviewUrl);
        }
        thumbnailPreviewUrl = URL.createObjectURL(thumbnailBlob);
        image.src = thumbnailPreviewUrl;
        image.style.objectFit = cropModeInput.value;
        image.style.display = "block";
        image.classList.remove("fade-in");
        requestAnimationFrame(() => image.classList.add("fade-in"));
        showMessage("Thumbnail ready. Select an MP3 file to add the cover.");
    } catch (error) {
        thumbnailBlob = null;
        image.hidden = true;
        if (thumbnailPreviewUrl) {
            URL.revokeObjectURL(thumbnailPreviewUrl);
            thumbnailPreviewUrl = null;
        }
        updateEmbedButton();
        showMessage(error.message || "Failed to fetch the thumbnail.");
    } finally {
        fetchButton.disabled = false;
        updateEmbedButton();
    }
});

audioFileInput.addEventListener("change", () => {
    const audioFile = audioFileInput.files[0];
    downloadLink.hidden = true;
    if (downloadUrl) {
        URL.revokeObjectURL(downloadUrl);
        downloadUrl = null;
    }

    if (audioFile && !audioFile.name.toLowerCase().endsWith(".mp3")) {
        audioFileInput.value = "";
        showMessage("Please select an MP3 file.");
    } else if (audioFile) {
        showMessage(`Selected: ${audioFile.name}`);
    }
    updateEmbedButton();
});

cropModeInput.addEventListener("change", () => {
    image.style.objectFit = cropModeInput.value;
});

embedButton.addEventListener("click", async () => {
    const audioFile = audioFileInput.files[0];
    if (!audioFile || !thumbnailBlob) {
        showMessage("Select an MP3 file and fetch a thumbnail first.");
        return;
    }

    const imageSize = Number(imageSizeInput.value);
    if (!Number.isInteger(imageSize) || imageSize < 128 || imageSize > 2000) {
        showMessage("Image size must be a whole number from 128 to 2000 pixels.");
        return;
    }

    const formData = new FormData();
    formData.append("audio", audioFile);
    formData.append("cover", thumbnailBlob, "cover-image");
    formData.append("size", String(imageSize));
    formData.append("fit", cropModeInput.value);

    embedButton.disabled = true;
    downloadLink.hidden = true;
    showMessage("Adding cover art to the MP3...");

    try {
        const response = await fetch("/api/embed", {
            method: "POST",
            body: formData
        });
        if (!response.ok) {
            const result = await response.json();
            throw new Error(result.error || "Failed to add cover art.");
        }

        const taggedAudio = await response.blob();
        if (downloadUrl) {
            URL.revokeObjectURL(downloadUrl);
        }
        downloadUrl = URL.createObjectURL(taggedAudio);
        const baseName = audioFile.name.replace(/\.mp3$/i, "");
        downloadLink.href = downloadUrl;
        downloadLink.download = `${baseName}-with-cover.mp3`;
        downloadLink.hidden = false;
        showMessage("Cover art added. Download the updated MP3 below.");
    } catch (error) {
        showMessage(error.message || "Failed to add cover art.");
    } finally {
        updateEmbedButton();
    }
});
