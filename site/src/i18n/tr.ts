import { benchTr } from './benchTr';
import { convertTr } from './convertTr';
import { watchTr } from './watchTr';
import { libTr } from './libTr';
import { studioPanelsTr } from './studioPanelsTr';
import { studioTr } from './studioTr';
import { compareTr } from './compareTr';
import type { Dict } from './en';
export const tr: Dict = {
  'nav.skip': 'Oynatıcıya geç', 'nav.features': 'Özellikler', 'nav.docs': 'Belgeler',
  'lang.label': 'Dil', 'theme.toggle': 'Açık / koyu temayı değiştir',
  'hero.title': 'ASS altyazıları, doğrudan tarayıcıda çizilir.',
  'hero.sub': 'PAR, .ass / .ssa dosyalarını düz DOM, SVG ve CSS ile çizer. WebAssembly yok, framework yok, gzip ile yaklaşık 72 kB.',
  'hero.cta': 'Altyazını oynat', 'hero.gh': 'GitHub\'da gör', 'hero.live': 'Canlı: şu an PAR çiziyor',
  'ctl.pause': 'Duraklat', 'ctl.play': 'Oynat',
  'feat.title': 'Neler sunuyor',
  'f1.t': 'Sıfır bağımlılık', 'f1.d': 'Gzip ile yaklaşık 72 kB, saf TypeScript. Çalışma zamanında paket ya da WebAssembly indirmesi yok.',
  'f2.t': 'DOM, SVG ve CSS', 'f2.d': 'Metin gerçek metin olarak kalır; stilini tarayıcı verir, yazı tiplerinizi kullanabilirsiniz.',
  'f3.t': 'Tak ve çalıştır', 'f3.d': 'Bir video ve .ass metni verin yeter. Letterbox, boyut değişimi, oynat, duraklat ve sarma kendiliğinden izlenir.',
  'f4.t': 'libass kurallarına yakın', 'f4.d': 'Etiket önceliği, \\t sırası, karaoke zamanlaması ve PlayRes yedekleri libass\'teki gibi çalışır (PlayRes\'siz betikler varsayılan 1080p, istenirse 384x288).',
  'f5.t': 'Deterministik', 'f5.d': 'Aynı girdi her zaman aynı çıktıyı verir. Satır kimlikleri dosya sırasından gelir, rastgelelikten değil.',
  'f6.t': 'Kare hızı sizde', 'f6.d': 'Her video karesinde çizin ya da 10 ile 200 fps arasında sınırlayın. Zamanı video kare hızına yuvarlayın.',
  'f7.t': 'Bölge ve yerleşim', 'f7.d': 'Altyazıyı görünen resme, konteynere ya da herhangi bir dikdörtgene, istediğiniz sanal çözünürlükte yerleştirin.',
  'f8.t': 'Dürüst sınırlar', 'f8.d': 'Her etiket çizilen, yaklaşık ya da desteklenmeyen olarak listelenir. Hepsini Lab içinde (Başvuru) kendiniz doğrulayın.',
'tab.matrix': 'Özellikler', 'tab.code': 'Kod',
  'mx.intro': 'Her satır kendi örneğini yükler. Durumlar README\'deki destek tablosuyla aynıdır.',
  'mx.test': 'Dene', 'st.rendered': 'Çiziliyor', 'st.approx': 'Yaklaşık', 'st.unsupported': 'Desteklenmiyor',
  'code.intro': 'Geçerli ayarlar için PAR.create çağrısı:', 'code.copy': 'Kodu kopyala', 'code.copied': 'Kopyalandı',
'm.lines': 'Etkin satır', 'm.fps': 'Çizim FPS (ölçülen)',
  'fonts.intro': 'Betikler yazı tiplerini adıyla ister. .ttf / .otf / .ttc / .woff / .woff2 dosyalarını (ya da bunları içeren bir .zip) bu bölümün herhangi bir yerine bırakın: PAR aile adını fonttan kendisi okur. .ass içine gömülü fontlar kendiliğinden yüklenir.',
  'fonts.pick': 'Font dosyası ekle', 'fonts.testLoad': 'Üretilen test fontunu yükle', 'fonts.testSave': 'Test fontunu indir', 'fonts.local': 'Cihaz fontlarını kullan (İzin ver)',
  'fonts.localOk': 'Yüklü fontlar açıldı: betiğin kullandığı ve başka hiçbir şeyin karşılamadığı adlar bu cihazdan yüklenir.',
  'fonts.localFail': 'Yerel font erişimi yok ya da reddedildi (yalnız Chromium, izin ister).',
  'fonts.used': 'Bu betiğin kullandığı fontlar', 'fonts.loaded': 'Yüklenen fontlar', 'fonts.noneUsed': 'Betik hiç metin fontu kullanmıyor.', 'fonts.noneLoaded': 'Henüz font yüklenmedi.',
  'fonts.missing': 'Eksik: {names}. Yerine genel yedek font çizilir; düzeltmek için font dosyasını ekleyin.',
  'fonts.remove': 'Kaldır', 'fonts.by': '{styles} | {lines} satır', 'fonts.synth': 'yapay {what}', 'fonts.bold': 'kalın', 'fonts.italic': 'italik',
  'fonts.unverified': 'bu tarayıcıda denetlenemiyor', 'fonts.loading': 'Fontlar yükleniyor...', 'fonts.failed': 'başarısız',
  'fonts.added': '{n} font eklendi.', 'fonts.error': '{name}: {error}',
  'fonts.how': 'Denemek için: "Fonts: user-supplied" ön ayarını açın, sonra "Üretilen test fontunu yükle"ye basın. Satırlar yedek fonttan dolu çubuklara, etiketleri eksikten kullanıcıya geçer.',
  'st.embedded': 'Gömülü', 'st.user': 'Kullanıcı', 'st.local': 'Yüklü', 'st.system': 'Sistem', 'st.missing': 'Eksik',
  'docs.title': 'Nasıl kullanılır', 'docs.api': 'Yazı tipi, kare hızı, güncelleme', 'docs.bench': 'Dosyanı ölç', 'docs.benchText': 'Aşağıdaki tezgâh altyazının ağır bölümlerini oynatır, kareleri libass ile karşılaştırır ve sayıları JSON olarak verir. Aynı ölçüm başsız da başlatılabilir:', 'docs.install': 'Kurulum', 'docs.use': 'Kullanım', 'docs.read': 'Daha fazlası', 'docs.issues': 'Sorun bildir',
  'foot.note': 'Bu depodaki yerel PAR kaynağıyla çizilir.',
  ...libTr,
  ...studioPanelsTr,
  ...convertTr,
  ...watchTr,
  'w.avoidControls': 'Çubuk altyazıyı yukarı itsin',
  'w.buffering': 'Altyazılar hazırlanıyor…',
  'w.settings': 'Ayarlar',
  ...studioTr,
  ...compareTr,
  ...benchTr,
};
