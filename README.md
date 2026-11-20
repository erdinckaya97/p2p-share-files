<div align="center">

# 🔗 P2P Share

**Dosyalarını sunucuya yüklemeden, doğrudan cihazdan cihaza paylaş.**

Bağlantıyı gönder, gerisini tarayıcı halletsin. Bir cihaz açık kaldığı sürece paylaşım yaşar.

[![Cloudflare Pages](https://img.shields.io/badge/Cloudflare-Pages-F38020?style=for-the-badge&logo=cloudflare&logoColor=white)](https://pages.cloudflare.com/)
[![WebRTC](https://img.shields.io/badge/WebRTC-P2P-333333?style=for-the-badge&logo=webrtc&logoColor=white)](https://webrtc.org/)
[![Encryption](https://img.shields.io/badge/AES--256--GCM-Uçtan%20uca-10b981?style=for-the-badge&logo=letsencrypt&logoColor=white)](#-güvenlik)
[![License](https://img.shields.io/badge/Lisans-MIT-6366f1?style=for-the-badge)](#-lisans)

[Özellikler](#-özellikler) · [Nasıl çalışır](#-nasıl-çalışır) · [Kurulum](#-kurulum) · [Ayarlar](#️-ayarlar) · [Güvenlik](#-güvenlik)

</div>

---

## ✨ Özellikler

<table>
<tr>
<td width="50%" valign="top">

### ⚡ Doğrudan aktarım
Dosyalar WebRTC ile tarayıcıdan tarayıcıya gider. Boyut ya da adet sınırı yok, sunucu aradan çıkar.

</td>
<td width="50%" valign="top">

### 👥 Yaşayan oda
Dosyaları tamamen alan her cihaz otomatik olarak kaynak olur. İlk paylaşan çıksa bile **açık kalan herhangi bir cihaz** paylaşımı devralır.

</td>
</tr>
<tr>
<td width="50%" valign="top">

### ☁️ Şifreli bulut yedeği
Kimse çevrimiçi değilse dosyalar Cloudflare R2'deki geçici yedekten iner. Son cihaz çıktıktan sonra **60 dakika** saklanır, sonra kendiliğinden silinir.

</td>
<td width="50%" valign="top">

### 🔄 Kesintiye dayanıklı
Aktarım ortasında bağlantı koparsa alıcı kaldığı yerden devam eder: başka bir cihazdan ya da buluttan.

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 🔒 Uçtan uca şifreli
Yedek tarayıcıda AES-256-GCM ile şifrelenir. Anahtar bağlantının `#` kısmında durur, sunucuya hiç gitmez.

</td>
<td width="50%" valign="top">

### 📱 Her cihazda
Mobil uyumlu arayüz, QR kod ile hızlı paylaşım, görsel önizleme, Türkçe / İngilizce dil desteği.

</td>
</tr>
</table>

## 🧭 Nasıl çalışır

Paylaşım bağlantısı bir **oda**dır:

```
https://site.pages.dev/?r=<odaId>#<şifreAnahtarı>
```

O an odanın kimliği kimdeyse dosyaları o gönderir. Kaynak giderse oda boş kalmaz:

```mermaid
flowchart LR
    A["👤 Paylaşan<br/>dosyaları seçer"] -->|WebRTC| B["👤 Alıcı 1"]
    A -->|WebRTC| C["👤 Alıcı 2"]
    A -.->|şifreli yedek| R[("☁️ Cloudflare R2<br/>geçici")]
    B -->|"paylaşan çıkınca<br/>kaynağı devralır"| D["👤 Sonradan gelen"]
    R -.->|"kimse çevrimiçi<br/>değilse"| E["👤 Alıcı 3"]
```

| Durum | Ne olur? |
| --- | --- |
| Paylaşan çevrimiçi | Alıcılar dosyaları doğrudan ondan alır |
| Paylaşan çıktı, tamamlanmış bir alıcı var | O alıcı ~1 saniyede kaynak olur, yeni gelenlere o gönderir |
| Kimse çevrimiçi değil | Alıcı şifreli yedekten indirir ve kendisi kaynak olur |
| Aktarım ortasında kopma | Kalan kısım başka bir kaynaktan ya da yedekten tamamlanır |

> [!NOTE]
> Kapanan sekmeler ve kopan bağlantılar ~10 saniye içinde algılanır; oda otomatik olarak toparlanır.

## 🚀 Kurulum

Bu repo GitHub üzerinden Cloudflare Pages'e bağlı. **`main` dalına her push'ta site otomatik olarak dağıtılır.** Bulut yedeğinin çalışması için Cloudflare'de bir kez R2 kovası oluşturman yeterli.

### 1. R2 kovasını oluştur

Cloudflare paneli → **R2 Object Storage** → **Create bucket**

- Bucket name: **`p2p-share-relay`** (bu isim `wrangler.toml` ile aynı olmalı)
- Konum: Automatic

Ardından kovanın **Settings → Object lifecycle rules** bölümünden bir kural ekle: *1 gün sonra nesneleri sil*. Asıl silme işini uygulama yapar; bu kural yalnızca ek güvencedir.

### 2. Proje adını kontrol et

`wrangler.toml` içindeki `name` değeri Pages projenin adıyla aynı olmalı:

```toml
name = "p2p-share-files"   # Pages panelindeki proje adın
```

### 3. Pages derleme ayarları

Pages projesi → **Settings → Builds & deployments**

| Ayar | Değer |
| --- | --- |
| Framework preset | `None` |
| Build command | *(boş bırak)* |
| Build output directory | `public` |

### 4. GitHub'a push et

```bash
git push origin main
```

Cloudflare Pages değişikliği görüp otomatik dağıtır. Hepsi bu. 🎉

> [!IMPORTANT]
> `wrangler.toml` dosyası projenin yapılandırma kaynağıdır. R2 bağlaması ve değişkenler bu dosyadan okunur; Pages panelinden ayrıca bağlama eklemene gerek yok (panelden eklenenler dikkate alınmaz).

> [!TIP]
> Bulut yedeğini kullanmak istemiyorsan `wrangler.toml` içindeki `[[r2_buckets]]` bloğunu silmen yeterli. Uygulama otomatik olarak saf P2P moduna geçer, R2 kovasına da gerek kalmaz.

## ⚙️ Ayarlar

`wrangler.toml` → `[vars]` bölümünden değiştir, push et:

| Değişken | Varsayılan | Açıklama |
| --- | --- | --- |
| `RELAY_TTL_MINUTES` | `60` | Son cihaz çıktıktan sonra yedeğin saklanma süresi (dakika, en fazla 1440). Bir yedek her durumda en fazla 24 saat yaşar. |
| `RELAY_MAX_MB` | `500` | Buluta yedeklenebilecek en büyük paylaşım boyutu. Daha büyük paylaşımlar yalnızca P2P çalışır. |

<details>
<summary><b>🌐 İsteğe bağlı: TURN sunucusu (zor ağlar için)</b></summary>

<br>

Bazı kurumsal ağlarda ve mobil operatörlerde doğrudan WebRTC bağlantısı kurulamaz. Bunun için Cloudflare'in TURN hizmetini açabilirsin:

1. Cloudflare paneli → **Realtime → TURN Server** → yeni bir anahtar oluştur.
2. Pages projesi → **Settings → Variables and Secrets** bölümüne iki **secret** ekle:
   - `TURN_KEY_ID`
   - `TURN_KEY_API_TOKEN`
3. Yeniden dağıt (boş bir commit push etmek yeterli).

TURN olmasa da bağlantı kurulamayan durumlarda bulut yedeği devreye girer.

</details>

<details>
<summary><b>🖥️ Kendi PeerServer'ını kullanmak</b></summary>

<br>

Eşleştirme (signaling) için varsayılan olarak ücretsiz PeerJS sunucusu (`0.peerjs.com`) kullanılır. Dosyalar bu sunucudan geçmez, yalnızca cihazlar birbirini bulur.

Kendi sunucunu kullanmak için `public/app.js` içinde:

```js
peer: { debug: 1, host: 'peer.ornek.com', port: 443, path: '/', secure: true },
```

ve `public/_headers` içindeki `connect-src` değerine kendi alan adını ekle.

</details>

## 🔐 Güvenlik

- **P2P aktarım** WebRTC'nin DTLS şifrelemesiyle korunur.
- **Bulut yedeği** tarayıcıda AES-256-GCM ile şifrelenir. Anahtar URL'nin `#` kısmındadır; tarayıcılar bu kısmı sunucuya göndermez, yani Cloudflare dosyaların içini göremez.
- Her parça oda kimliğine ve sırasına bağlı şifrelenir; parçalar değiştirilemez ya da yer değiştirilemez.
- Yedeğe yazma ve silme işlemleri yalnızca paylaşanın tarayıcısındaki gizli anahtarla yapılabilir.
- Karşı taraftan gelen dosya adları her zaman düz metin olarak gösterilir (XSS koruması).
- Sıkı bir **Content-Security-Policy** uygulanır; harici betik yüklenmez, kütüphaneler repo içindedir.

> [!WARNING]
> Bağlantıya sahip olan herkes dosyalara erişebilir. Bağlantıyı yalnızca güvendiğin kişilerle paylaş.

## 📁 Proje yapısı

```
📦 p2p-share-files
├── 📂 public/                 → Statik site (Pages çıktı klasörü)
│   ├── index.html
│   ├── app.js                 → Oda, P2P ve yedek mantığı
│   ├── styles.css
│   ├── _headers               → Güvenlik başlıkları
│   └── 📂 vendor/             → PeerJS 1.5.5, qrcode-generator
├── 📂 functions/api/          → Cloudflare Pages Functions
│   ├── relay/[[path]].js      → Şifreli geçici yedek API'si (R2)
│   └── turn.js                → İsteğe bağlı TURN kimlik bilgileri
└── wrangler.toml              → Pages yapılandırması
```

<details>
<summary><b>💻 Yerel geliştirme</b></summary>

<br>

```bash
npm install
npm run dev
```

Site `http://localhost:8788` adresinde açılır; R2 yerelde simüle edilir, Cloudflare hesabı gerekmez.

</details>

## 📝 Notlar

- Alınan dosyalar tarayıcı belleğinde tutulur. Birkaç GB'lık dosyalarda cihazın belleği sınır olabilir.
- Yedek API'si herkese açıktır ama oda kimlikleri tahmin edilemez, boyut ve süre sınırlıdır. Kötüye kullanım görürsen `RELAY_MAX_MB` değerini düşür.

## 📄 Lisans

MIT

<div align="center">
<sub>WebRTC ile cihazdan cihaza · Cloudflare Pages üzerinde çalışır</sub>
</div>
