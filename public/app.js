const fileInput = document.querySelector('#image-input');
const dropzone = document.querySelector('#dropzone');
const uploadEmpty = document.querySelector('#upload-empty');
const imagePreview = document.querySelector('#image-preview');
const promptInput = document.querySelector('#prompt');
const promptCount = document.querySelector('#prompt-count');
const generateButton = document.querySelector('#generate-button');
const statusMessage = document.querySelector('#status');
const resultEmpty = document.querySelector('#result-empty');
const resultContent = document.querySelector('#result-content');
const resultImage = document.querySelector('#result-image');
const downloadLink = document.querySelector('#download-link');
const allowedTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const maxFileSize = 8 * 1024 * 1024;
let selectedImage = null;

function setStatus(message, type = '') {
  statusMessage.textContent = message;
  statusMessage.className = `status ${type}`.trim();
}

function readAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Görsel okunamadı. Lütfen farklı bir dosya deneyin.'));
    reader.readAsDataURL(file);
  });
}

function resetResult() {
  resultContent.hidden = true;
  resultEmpty.hidden = false;
  resultImage.removeAttribute('src');
  downloadLink.removeAttribute('href');
}

async function handleFile(file) {
  if (!file) return;
  if (!allowedTypes.has(file.type)) {
    setStatus('Desteklenen bir görsel yükleyin: JPG, PNG, WebP veya GIF.', 'error');
    return;
  }
  if (file.size > maxFileSize) {
    setStatus('Görsel boyutu 8 MB’den küçük olmalıdır.', 'error');
    return;
  }
  try {
    selectedImage = await readAsDataUrl(file);
    imagePreview.src = selectedImage;
    imagePreview.hidden = false;
    uploadEmpty.hidden = true;
    generateButton.disabled = false;
    resetResult();
    setStatus('Görsel hazır. Şimdi promptunuzu yazın.', 'success');
  } catch (error) {
    setStatus(error.message, 'error');
  }
}

fileInput.addEventListener('change', async () => {
  const [file] = fileInput.files;
  await handleFile(file);
  fileInput.value = '';
});

dropzone.addEventListener('click', () => fileInput.click());
dropzone.addEventListener('keydown', event => {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    fileInput.click();
  }
});
for (const eventName of ['dragenter', 'dragover']) {
  dropzone.addEventListener(eventName, event => {
    event.preventDefault();
    dropzone.classList.add('dragging');
  });
}
for (const eventName of ['dragleave', 'drop']) {
  dropzone.addEventListener(eventName, event => {
    event.preventDefault();
    dropzone.classList.remove('dragging');
  });
}
dropzone.addEventListener('drop', event => handleFile(event.dataTransfer.files[0]));

promptInput.addEventListener('input', () => {
  promptCount.textContent = `${promptInput.value.length} / 1000`;
});

generateButton.addEventListener('click', async () => {
  if (!selectedImage) {
    setStatus('Önce bir görsel yükleyin.', 'error');
    return;
  }
  const prompt = promptInput.value.trim();
  if (!prompt) {
    setStatus('Lütfen nasıl değiştirmek istediğinizi yazın.', 'error');
    promptInput.focus();
    return;
  }
  generateButton.disabled = true;
  generateButton.textContent = 'Oluşturuluyor…';
  setStatus('Görseliniz işleniyor. Bu biraz sürebilir…');
  try {
    const response = await fetch('/api/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt, image: selectedImage })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data.error || 'Görsel oluşturulamadı. Lütfen tekrar deneyin.');
    }
    resultImage.src = data.imageUrl;
    downloadLink.href = data.imageUrl;
    resultEmpty.hidden = true;
    resultContent.hidden = false;
    setStatus('Görseliniz hazır!', 'success');
  } catch (error) {
    setStatus(error.message || 'Beklenmeyen bir hata oluştu.', 'error');
  } finally {
    generateButton.disabled = false;
    generateButton.textContent = 'Görseli oluştur';
  }
});
