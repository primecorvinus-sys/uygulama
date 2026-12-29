# PromptPix

Tarayıcıdan görüntüden görüntüye düzenleme yapan sade bir web uygulaması. Kullanıcı kayıt veya API anahtarı girmez; Replicate tokenı yalnızca sunucu ortam değişkeninde tutulur.

## Çalıştırma

Node.js 20 veya üzeri gerekir. Dış paket kurulumu gerekmez.

```bash
export REPLICATE_API_TOKEN="your-token"
npm start
```

Uygulama `http://localhost:3000` adresinde açılır. Farklı port için `PORT` değişkenini kullanabilirsiniz.

## Test

```bash
npm test
```

## Model ve ücret

Uygulama Replicate üzerinde `black-forest-labs/flux-kontext-pro` modelini kullanır. Replicate’ın Try for Free koleksiyonunda sınırlı ücretsiz çalıştırma sunabilir; ücretsiz limit dolduğunda ücretli kredi gerekir. Güncel koşullar için [Replicate Try for Free](https://replicate.com/collections/try-for-free) sayfasını kontrol edin.

Dağıtım yapılan Node.js ortamında `REPLICATE_API_TOKEN` değişkenini tanımlayın. Tokenı frontend koduna veya repoya eklemeyin.
