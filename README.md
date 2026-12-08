# CEO Asistan (Comet & Chrome AI Browser Copilot)

Perplexity Comet, Google Chrome, Microsoft Edge ve Chromium tarayıcıları için **kredisiz**, **yerel Antigravity CLI (`agy`)** ve isteğe bağlı **Ollama** destekli yan panel sayfa okuyucu ve tarayıcı otomasyon asistanı (*Comet Computer Use* alternatifi).

---

## 🤖 Antigravity Kullanıyorsan: Tek Cümlede Kurulum

Bu repoyu kopyalayıp kendi bilgisayarına kurmak için Antigravity sohbetine şunu yapıştırman yeterli:

> `https://github.com/ceygon/ceo-asistan` reposunu bilgisayarıma klonla, `scripts/install_host.py` kurulumunu çalıştırıp ping ve `agy models` testini doğrula (eğer CLI oturumu kapalıysa bana söyle), sonra bana tarayıcıda yükleyeceğim `extension` klasör yolunu söyle.

---

## 🔑 Arkadaşlarımın Antigravity (`agy`) Hesabı Nasıl Bağlanır?

Ekstra API anahtarı, token veya ek ayar gerekmez:
1. Bilgisayarında **Antigravity CLI (`agy` / `agy.exe`)** kurulu ve oturum açık olması yeterlidir *(not: sadece Antigravity Desktop IDE kuruluysa ayrıca `agy` CLI kurulumu ve bir kez terminalden `agy` ile giriş yapılmış olması gerekir)*.
2. `KUR.bat` (veya `python scripts/install_host.py`) çalıştığında sistemindeki `agy` yürütülebilir dosyasını **otomatik bulur**, modelleri (`agy models`) algılar ve Chrome, Edge, Comet, Brave, Vivaldi, Opera, Chromium için Native Messaging kaydını oluşturur.
3. Kendi yerel bilgisayarında **Ollama** kurulu olanlar alt çubuktaki **`☁️ AGY | 🦙 Ollama`** anahtarından tek tıkla kota harcamadan yerel modellere geçebilir; Ollama kurulu olmayanlarda ise eklenti doğrudan **`☁️ AGY`** ile tam işlevle çalışır.

### 🩺 Sorun Giderme: Modeller Gözükmüyorsa?
1. Yan panelin altındaki kırmızı uyarı mesajını okuyun (eksik `agy.exe` veya kapalı oturum uyarısını doğrudan yazar).
2. Terminalde `agy --version` ve `agy models` komutlarının model listesi döndürdüğünü doğrulayın; giriş istiyorsa `agy` yazıp oturumu açın ve yan panelde `↻` butonuna basın.
3. Proje klasöründe `python scripts/install_host.py --kontrol` çalıştırıp hangi adımda eksik olduğunu görün.
4. Kurulumdan sonra tarayıcıyı (Comet/Chrome) bir kez tamamen kapatıp yeniden açın.

---

## ✨ Öne Çıkan Özellikler

- **2 Akıllı Mod (Sıfır Mod Değiştirme Eforu):**
  - **✋ Onaylı:** Normal soru sorduğunda doğrudan yanıt verir; *"formu doldur / Next'e bas / Sözcü'ye git"* gibi eylem istediğinde adımları kartta gösterir, **`▶ Uygula`** dedikten sonra uygular.
  - **⚡ Otonom:** Siteye gitme (`navigate`, `open_tab`, `go_back`), arama yapıp Enter'a basma (`type` + `submit`), ürün sepete ekleme, çok adımlı form doldurma, radio/checkbox işaretleme ve klasik/özel menü seçmeyi adım adım kendi yürütür. Parola, gerçek ödeme veya CAPTCHA görünce otomatik durup onay ister.
- **🧩 Sekme Bazlı İzole Yan Panel:** Her sekme kendi CEO Asistan oturumuna sahiptir; bir sekmede iş yaparken başka sekmeye geçtiğinizde diğer sekmenin açık işlemi karışmaz.
- **⏳ Auto-Next (0 Kota, Arka Plan Destekli):** AI kullanmadan *"Next, İleri, Devam, Continue"* gibi geri sayımlı/kilitli butonları arka planda izler; başka sekmeye geçseniz bile kendi sekmesinde aktifleştiği saniye basar.
- **⚡ Slash Komutları (`/`):** Mesaj kutusuna `/` yazınca `/ozet`, `/cevir`, `/form`, `/hata`, `/yanit` kısayolları açılır.
- **📋 Kopyala & ↳ Kutuya Yaz:** Her yanıtın altında tek tıkla kopyalama ve sayfadaki aktif metin kutusuna doğrudan yazma düğmesi vardır.
- **📤 AGY'ye Gönder (Canlı Ekran Köprüsü):** Açık sayfanın metnini, etkileşimli elemanlarını ve ekran görüntüsünü standart **`~/.ceo-asistan/live_context/latest_page.md`** + **`latest_screen.png`** dosyalarına kaydeder; Antigravity sohbetinde *"AGY'ye gönderdim, bak"* dediğinde doğrudan bu bağlam okunur.
- **🛡️ Otomatik Gizlilik Maskelemesi:** API anahtarları (`sk-`, `ghp_`, `AIza`, `Bearer`) ve Luhn doğrulamalı kart numaraları modele gönderilmeden önce otomatik maskelenir (`[GİZLENDİ]`).

---

## 🛠️ Manuel Kurulum (Windows & macOS)

### 1. Native Host Kurulumu
- **Windows:** `KUR.bat` dosyasına çift tıkla (veya terminalde `python scripts\install_host.py` çalıştır).
- **macOS:** `./install.sh` (veya `python3 scripts/install_host.py`) çalıştır.

Çıktıda `"sonuç": "TAMAM"` ve `Native Host Ping: ok` gördükten sonra:

### 2. Tarayıcıya Eklenti Yükleme (10 Saniye)
1. Comet veya Chrome'da `comet://extensions` (veya `chrome://extensions`) aç.
2. Sağ üstten **Geliştirici modu (Developer mode)** anahtarını aç.
3. **Paketlenmemiş öğe yükle (Load unpacked)** butonuna basıp repo içindeki **`extension`** klasörünü seç.
4. *(İsteğe bağlı — yerel `file://` HTML dosyalarını da okumak için)* Eklenti ayrıntılarından **Dosya URL'lerine erişime izin ver** anahtarını aç.

---

## 🧪 Testler

```bash
node --test tests/test_protocol.mjs
python tests/test_host.py -v
```
