# P2P Share

Tarayıcıdan tarayıcıya (WebRTC) dosya paylaşımı. Cloudflare Pages üzerinde çalışır.

- **Oda mantığı:** Paylaşım bağlantısı bir "oda"dır. Dosyaların tamamını alan her cihaz otomatik olarak kaynak olur; ilk paylaşan çıksa bile **açık kalan herhangi bir cihaz** paylaşımı devralır ve yeni gelenlere dosyaları gönderir.
- **Bulut yedeği (isteğe bağlı):** Dosyalar tarayıcıda AES-256-GCM ile şifrelenip Cloudflare R2'ye geçici olarak yüklenir. Kimse çevrimiçi değilse alıcılar buradan indirir. Anahtar yalnızca bağlantının `#` sonrasındaki kısmında durur, sunucuya hiç gitmez. Yedek, odadaki son cihaz çıktıktan sonra varsayılan olarak **60 dakika** saklanır, sonra silinir.
- **Kesintiye dayanıklı:** Aktarım ortasında kaynak koparsa alıcı kaldığı yerden devam eder (başka bir kaynaktan ya da buluttan).
- Sınırsız dosya sayısı, görsel önizleme, QR kod, Türkçe/İngilizce arayüz.

## Nasıl çalışır

```
Bağlantı:  https://site/?r=<odaId>#<şifreAnahtarı>

PeerJS kimliği "p2ps-<odaId>" kimdeyse odanın kaynağı odur.
  ├─ Paylaşan  → kimliği alır, dosyaları sunar, (seçiliyse) şifreli yedeği R2'ye yükler
  ├─ Alıcı     → kaynağa bağlanır, dosyaları alır, bitince "yedek kaynak" olur
  ├─ Kaynak giderse → dosyaları tamamlanmış bir alıcı kimliği devralır
  └─ Kimse yoksa   → alıcı R2'deki şifreli yedekten indirir ve kaynak olur
```

Bağlantı kopmaları uygulama seviyesinde ping ile ~10 saniyede algılanır.

## Proje yapısı

```
public/                 Statik site (Pages çıktı klasörü)
  index.html, app.js, styles.css
  vendor/               PeerJS 1.5.5 ve qrcode-generator (CDN bağımlılığı yok)
  _headers              Güvenlik başlıkları (CSP vb.)
functions/api/
  relay/[[path]].js     Şifreli geçici yedek API'si (R2)
  turn.js               İsteğe bağlı Cloudflare TURN kimlik bilgileri
wrangler.toml           Pages yapılandırması (R2 bağlaması, süre ve boyut ayarları)
```

## Cloudflare Pages kurulumu

1. **R2 kovasını oluştur** (bir kez):

   ```bash
   npm install
   npx wrangler login
   npm run relay:create
   ```

   Bu komut `p2p-share-relay` kovasını oluşturur ve 1 günden eski nesneleri silen bir yaşam döngüsü kuralı ekler (asıl silme işi uygulama tarafından yapılır; bu kural yedek güvenliktir).

2. **`wrangler.toml` içindeki `name` alanını** Pages projenin adıyla aynı yap.

3. **Pages projesi ayarları** (Settings → Builds):
   - Framework preset: `None`
   - Build command: *(boş)*
   - Build output directory: `public`

   `wrangler.toml` içinde `pages_build_output_dir` tanımlı olduğu için bağlamalar (R2, değişkenler) dosyadan okunur; panelden ayrıca eklemen gerekmez.

4. GitHub'a push et; Pages otomatik dağıtır.

### Ayarlar (`wrangler.toml` → `[vars]`)

| Değişken | Varsayılan | Açıklama |
| --- | --- | --- |
| `RELAY_TTL_MINUTES` | `60` | Son cihaz çıktıktan sonra yedeğin saklanma süresi (en fazla 1440). Bir yedek her durumda en fazla 24 saat yaşar. |
| `RELAY_MAX_MB` | `500` | Buluta yedeklenebilecek en büyük oda boyutu. Daha büyük paylaşımlar yalnızca P2P çalışır. |

Bulut yedeğini tamamen kapatmak için `[[r2_buckets]]` bloğunu sil; uygulama otomatik olarak saf P2P moduna geçer.

### İsteğe bağlı: TURN sunucusu

Bazı kurumsal ağlarda ya da mobil operatörlerde doğrudan WebRTC bağlantısı kurulamaz. Cloudflare Realtime TURN kullanmak için panelde bir TURN anahtarı oluştur ve Pages projesine **gizli değişken (secret)** olarak ekle:

```bash
npx wrangler pages secret put TURN_KEY_ID
npx wrangler pages secret put TURN_KEY_API_TOKEN
```

TURN olmasa bile bağlantı kurulamayan durumlarda bulut yedeği devreye girer.

## Yerel geliştirme

```bash
npm install
npm run dev        # http://localhost:8788 (R2 yerelde simüle edilir)
```

## Notlar

- Eşleştirme (signaling) için ücretsiz PeerJS sunucusu (`0.peerjs.com`) kullanılır; dosyalar bu sunucudan geçmez. Kendi PeerServer'ını kullanmak istersen `public/app.js` içindeki `CONFIG.peer` alanına `host/port/path` ekle ve `_headers` içindeki `connect-src` değerini güncelle.
- Alınan dosyalar tarayıcı belleğinde tutulur. Çok büyük dosyalarda (birkaç GB) cihazın belleği sınır olabilir.
- Bulut yedeği API'si herkese açıktır (oda kimliği tahmin edilemez, yazma işlemleri sahip anahtarı ister, boyut ve süre sınırlıdır). Kötüye kullanım görürsen `RELAY_MAX_MB` değerini düşür.

## Lisans

MIT
