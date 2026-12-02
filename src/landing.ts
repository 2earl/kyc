/**
 * kyc.2earl.com's front page: what the service is, for the people who decide to buy it.
 *
 * Server-rendered, no script, Turkish by default and English beside it. Everything it claims is
 * true of the product today (docs/DESIGN.md, CONTRACTS.md); what is planned says so. No customer
 * logos, testimonials or certifications we do not have. Prices come from the plans customers can
 * choose (D1), so the page never disagrees with sign-up.
 */
import { seal } from './brand';
import { DRAFT } from './stage';
import { featuresOf } from './domain/billing';

export type Lang = 'tr' | 'en';

export interface LandingPlan {
  name: string;
  currency: string;
  monthly_fee_minor: number;
  included_sessions: number;
  prices: string;
  features: string;
}

export interface LandingData {
  lang: Lang;
  plans: LandingPlan[];
  support: { email: string; hours: string };
  operator: string | null;
  draft?: boolean;
}

const T = {
  tr: {
    title: '2earl KYC · Türkiye için kimlik doğrulama',
    description:
      'Canlılık testi, T.C. kimlik kartı ve e-Devlet belgeleri tek bağlantıda. Her sonuç neyin kanıtlandığını söyler ve imzalıdır.',
    skip: 'İçeriğe geç',
    nav_how: 'Nasıl çalışır',
    nav_what: 'Neyi doğrular',
    nav_security: 'Güvenlik',
    nav_dev: 'Geliştiriciler',
    nav_pricing: 'Fiyatlar',
    sign_in: 'Giriş yap',
    start: 'Ücretsiz başlayın',
    other_lang: 'English',
    eyebrow: 'Türkiye için kimlik doğrulama',
    h1a: 'Kimliği doğrulayın.',
    h1b: 'Kararı mühürleyin.',
    lede: 'Canlılık testi, T.C. kimlik kartı ve e-Devlet belgeleri tek bağlantıda. Her sonuç neyin kanıtlandığını açıkça söyler ve imzalı gelir.',
    talk: 'Ekibimizle görüşün',
    fact1: 'Uygulama indirmeden, telefonun tarayıcısında',
    fact2: 'Kanıtlar AB’de, oturum başına anahtarla şifreli',
    fact3: 'Ayda 25 doğrulama ücretsiz',
    rec_title: 'Doğrulama tutanağı',
    rec_sample: 'Örnek',
    rec_live: 'Canlılık testi',
    rec_live_d: 'Canlı hareket protokolü, sunucuda yüz karşılaştırması',
    rec_card: 'T.C. kimlik kartı',
    rec_card_d: 'MRZ ve T.C. kimlik no. kontrol haneleri, ön-arka tutarlılığı',
    rec_doc: 'İkametgâh (e-Devlet)',
    rec_doc_d: 'Barkodla doğrulandı, kişinin kimlik numarasına bağlı',
    rec_chip: 'Kartın çipi',
    rec_chip_d: 'Okunmadı; bu seviyede yapılmaz ve sonuçta böyle yazar',
    rec_ok: 'Tamam',
    rec_not_done: 'Yapılmadı',
    rec_decision: 'Karar',
    rec_approved: 'Onaylandı',
    rec_level: 'Güvence',
    rec_reviewed: 'Bir kişi inceledi',
    why_title: 'Neden 2earl KYC',
    why_lede:
      'Dünyanın her ülkesini kapsamaya çalışmıyoruz. Türkiye’de bir kişinin kim olduğunu, belgeleriyle birlikte, açık ve denetlenebilir biçimde göstermeye odaklanıyoruz.',
    why1_t: 'Türkiye için yapıldı',
    why1_d:
      'T.C. kimlik kartı, e-Devlet belgeleri, Türkçe akış ve KVKK esas alınarak yazılmış bir veri işleyen sözleşmesi (henüz hukukçu incelemesinden geçmedi). İngilizce de hazır.',
    why2_t: 'Neyi kanıtladığını söyler',
    why2_d:
      'Her sonuçta güvence seviyesi ve kalıcı gerekçe kodları var. Yapılmayan bir kontrol de sessizce geçilmez; sonuçta yazar.',
    why3_t: 'Kanıtı korur, gerekeni siler',
    why3_d:
      'Görüntüler AB’de şifreli durur, yüz şablonu hiçbir yerde saklanmaz, süre dolunca ya da siz istediğinizde silinir. Kart fotoğrafları okunmak için ABD’deki Anthropic’e gider.',
    how_title: 'Nasıl çalışır',
    how1_t: 'Bağlantı oluşturun',
    how1_d:
      'Panelden ya da tek bir API çağrısıyla. Kişiye SMS, e-posta veya kendi uygulamanızdan gönderin.',
    how2_t: 'Kişi telefonundan geçer',
    how2_d:
      'Açık rıza, canlılık testi, kimlik kartının iki yüzü; iş akışınız isterse e-Devlet belgesi. Birkaç dakika sürer.',
    how3_t: 'Kararı ve kanıtı alın',
    how3_d:
      'İmzalı webhook ve doğrulama tutanağı gelir. Makinenin karar veremediğini sizin ekibiniz ya da bizim arka ofisimiz inceler.',
    what_title: 'Neyi doğrular',
    what1_t: 'Canlılık ve yüz',
    what1_d:
      'Kişiden rastgele hareketler istenir; kare kare kaydedilir. Yüz, kimlik kartındaki fotoğrafla sunucuda ayrıca karşılaştırılır.',
    what2_t: 'T.C. kimlik kartı',
    what2_d:
      'Arka yüzdeki MRZ okunur, kontrol haneleri ve T.C. kimlik numarası algoritması denetlenir, ön yüzle karşılaştırılır.',
    what3_t: 'e-Devlet belgeleri',
    what3_d:
      'İkametgâh ve nüfus kayıt örneği; adli sicil kaydı yalnız uyum onayıyla. Arka ofisimiz belgeyi e-Devlet’in barkod doğrulamasıyla, kişinin kimlik numarasına bağlı olarak kontrol eder.',
    what4_t: 'İnceleme konsolu',
    what4_d:
      'Her oturumun kareleri, kart görüntüleri ve kontrolleri tek ekranda. Kararı kendi ekibiniz verir ya da yönetilen incelemeyi seçersiniz; her görüntüleme kayda geçer.',
    levels_title: 'Güvence seviyeleri',
    levels_lede:
      'Her sonuç hangi seviyeye ulaştığını taşır. İş akışınız bir seviye ister; ulaşılamayan oturum daha düşük bir seviyede sessizce onaylanmaz, incelemeye ya da redde gider.',
    lv_col_level: 'Seviye',
    lv_col_proves: 'Kanıtladığı',
    lv_col_status: 'Durum',
    lv1: 'Canlı test protokolü izlendi, kart verisi kendi içinde tutarlı, kanıtı bir kişi inceledi.',
    lv2: 'Ayrıca yüz eşleşmesi ve canlılık sunucuda, kayıtlı karelerden yeniden hesaplandı.',
    lv3: 'Ayrıca kartın çipi okundu ve imzası devletin sertifikasına bağlandı.',
    lv4: 'Ayrıca nüfus kaydı sorgusu ya da eğitimli bir temsilciyle kayıtlı görüntülü görüşme.',
    st_now: 'Bugün',
    st_next: 'Hazırlanıyor',
    st_planned: 'Planlı',
    st_enterprise: 'Kurumsal kurulumla',
    sec_title: 'Güvenlik ve KVKK',
    sec_lede:
      'Kimlik verisi bir şirketin taşıdığı en ağır sorumluluklardan biri. Bu yüzden kanıtı az tutuyor, şifreliyor ve süresi gelince siliyoruz.',
    sec1_t: 'AB’de şifreli',
    sec1_d:
      'Görüntüler AB yetki alanındaki depolamada, AES-256-GCM ile ve her oturum için ayrı anahtarla şifrelenir. Kimlik kartının fotoğrafları okunmak için ABD’deki Anthropic’e gönderilir; Anthropic bunları en çok 30 gün saklayabilir.',
    sec2_t: 'Yüz şablonu yok',
    sec2_d: 'Yüz karşılaştırması anlık yapılır; biyometrik şablon hiçbir yerde saklanmaz.',
    sec3_t: 'Saklama sizin elinizde',
    sec3_d:
      'İş akışı başına 30 gün, 7 gün ya da karar anında silme. Kişi ya da oturum bazında silme API’si.',
    sec4_t: 'Değiştirilemez kayıt',
    sec4_d:
      'Her işlem zincirleme özetli bir denetim kaydına yazılır; kayıtta kişisel veri bulunmaz.',
    sec5_t: 'Kararı sunucu verir',
    sec5_d:
      'Tarayıcının hesapladığı skorlar yalnız iddia olarak kaydedilir; onay kararını tek başına belirleyemez.',
    sec6_t: 'İzleyici yok',
    sec6_d:
      'Reklam ve analiz izleyicisi kullanılmaz. Fontlar dahil her şey kendi sunucumuzdan gelir.',
    sec_agreement: 'Hizmet ve veri işleme sözleşmesini okuyun',
    dev_title: 'Geliştiriciler için',
    dev_lede: 'Üç çağrı ve bir webhook. Önce sandbox’ta, gerçek kimlik olmadan deneyin.',
    dev1: 'Oturum oluşturun, kişiyi dönen bağlantıya yönlendirin.',
    dev2: 'İmzalı webhook ile sonucu alın; HMAC-SHA256 imzası.',
    dev3: 'Her kararla gelen tutanağı (JWS, ES256) çevrimdışı doğrulayın.',
    dev4: 'Sandbox’ta özel konu adlarıyla onay, inceleme ve red akışlarını deneyin.',
    dev_guide: 'API belgeleri',
    price_title: 'Fiyatlar',
    price_lede:
      'Kurulum ücreti yok. Aylık ücrete dahil doğrulamalar, fazlası tane başına. Fiyatlara KDV dahil değildir.',
    per_month: '/ ay',
    free: 'Ücretsiz',
    incl: '{n} doğrulama / ay dahil',
    over: 'Fazlası tanesi {p}',
    managed: 'Arka ofisimizin incelemesi tanesi {p}',
    own_review: 'Kendi ekibinizin incelemesi',
    docs_res: 'İkametgâh ve nüfus kayıt belgesi',
    layer1: 'Katman 1 · canlı yüz kontrolü',
    layer2: 'Katman 2 · yüz ve kimlik kartı, otomatik',
    layer3: 'Katman 3 · e-Devlet belgeleri ve arka ofis onayı',
    layer_each: '{l}, tanesi {p}',
    seats: '{n} ekip üyesi',
    choose: 'Bu planla başlayın',
    ent_name: 'Kurumsal',
    ent_price: 'Görüşerek',
    ent1: 'Adli sicil kaydı (uyum onayıyla)',
    ent2: 'Yönetilen inceleme ve hizmet seviyesi',
    ent3: 'Sözleşmeli fiyat, fatura ile ödeme',
    ent_cta: 'Bize yazın',
    paypal: 'Hizmet taslak aşamasında: şu an ücret alınmaz, fiyatlar yayına giriş için plandır.',
    draft:
      'Taslak hizmet: 2earl KYC henüz yayında değildir ve yalnız deneme içindir. Ücret alınmaz; gerçek müşterilerinizin kimliğini doğrulamak ya da yasal bir yükümlülüğü yerine getirmek için kullanmayın.',
    faq_title: 'Sık sorulanlar',
    q1: 'Bankaların uzaktan müşteri edinimi için kullanılabilir mi?',
    a1: 'Hayır, tek başına değil. BDDK’nın uzaktan kimlik tespiti düzenlemesi, eğitimli bir müşteri temsilcisiyle görüntülü görüşme ister. 2earl KYC temsilcisiz çalışır; görüşme öncesi ön kontrol ve belge toplama için kullanılabilir.',
    q2: 'Kişinin bir uygulama indirmesi gerekir mi?',
    a2: 'Hayır. Bağlantı telefonun tarayıcısında açılır; kamera izni yeterlidir.',
    q3: 'Veriler nerede ve ne kadar saklanır?',
    a3: 'Görüntüler AB yetki alanında şifreli durur; kimlik kartı fotoğrafları okunmak için ABD’deki Anthropic’e gönderilir ve orada en çok 30 gün kalabilir. Varsayılan saklama, karardan sonra 30 gündür; iş akışı başına 7 güne indirebilir ya da karar anında sildirebilirsiniz. Karar ve gerekçe kodları sözleşmede yazan süre boyunca kalır.',
    q4: 'Kimlik kartının gerçek olduğunu doğruluyor musunuz?',
    a4: 'Bugün kartın çipini okumuyoruz; bu yüzden sonuçta “orijinallik kontrolü yapılmadı” yazar. Kart verisinin tutarlılığını, canlılığı ve yüz eşleşmesini kontrol ediyor, şüpheli olanı bir kişiye gösteriyoruz. Çip okuma planlı.',
    q5: 'İncelemeyi kendi ekibimiz yapabilir mi?',
    a5: 'Evet. Varsayılan olarak kendi ekibiniz panelden inceler. İsterseniz İşletme planıyla arka ofisimizin incelemesini seçersiniz.',
    q6: 'Nasıl denerim?',
    a6: '2earl hesabınızla giriş yapın, şirketinizi ekleyin ve Deneme planını seçin: ayda 25 doğrulama ücretsiz, kredi kartı istenmez.',
    end_title: 'İlk doğrulamanızı bugün yapın.',
    end_lede: 'Hesap açmak birkaç dakika sürer. Sorularınız için ekibimiz burada.',
    footer_support: 'Destek',
    footer_hours: 'Çalışma saatleri',
    footer_legal: 'Sözleşme',
    footer_staff: '2earl personeli',
    footer_operator: 'İşletmeci',
    footer_part: '2earl’ın bir hizmetidir.',
  },
  en: {
    title: '2earl KYC · Identity verification for Türkiye',
    description:
      'Liveness, the Turkish ID card and e-Devlet documents in one link. Every result says what was proven, and is signed.',
    skip: 'Skip to content',
    nav_how: 'How it works',
    nav_what: 'What it checks',
    nav_security: 'Security',
    nav_dev: 'Developers',
    nav_pricing: 'Pricing',
    sign_in: 'Sign in',
    start: 'Start free',
    other_lang: 'Türkçe',
    eyebrow: 'Identity verification for Türkiye',
    h1a: 'Verify the person.',
    h1b: 'Seal the decision.',
    lede: 'Liveness, the Turkish ID card and e-Devlet documents in one link. Every result says plainly what was proven, and arrives signed.',
    talk: 'Talk to our team',
    fact1: 'No app to install, in the phone’s browser',
    fact2: 'Evidence in the EU, encrypted with a key per session',
    fact3: '25 verifications a month free',
    rec_title: 'Verification record',
    rec_sample: 'Sample',
    rec_live: 'Liveness',
    rec_live_d: 'Live movement protocol, face compared on the server',
    rec_card: 'Turkish ID card',
    rec_card_d: 'MRZ and ID number check digits, front and back agree',
    rec_doc: 'Residence (e-Devlet)',
    rec_doc_d: 'Verified by its barcode, bound to the person’s ID number',
    rec_chip: 'Card chip',
    rec_chip_d: 'Not read; not done at this level, and the result says so',
    rec_ok: 'Passed',
    rec_not_done: 'Not done',
    rec_decision: 'Decision',
    rec_approved: 'Approved',
    rec_level: 'Assurance',
    rec_reviewed: 'Reviewed by a person',
    why_title: 'Why 2earl KYC',
    why_lede:
      'We don’t try to cover every country in the world. We focus on showing who a person in Türkiye is, with their documents, clearly and in a way you can audit.',
    why1_t: 'Made for Türkiye',
    why1_d:
      'The Turkish ID card, e-Devlet documents, a Turkish flow and a processing agreement written around KVKK (not yet reviewed by a lawyer). English is ready too.',
    why2_t: 'Says what it proved',
    why2_d:
      'Every result carries an assurance level and stable reason codes. A check that wasn’t done is never skipped quietly; the result says so.',
    why3_t: 'Keeps the evidence safe, deletes what it should',
    why3_d:
      'Images stay encrypted in the EU, no face template is kept anywhere, and they are deleted when their time is up or when you ask. Card photos go to Anthropic in the USA to be read.',
    how_title: 'How it works',
    how1_t: 'Create a link',
    how1_d: 'From the dashboard or with one API call. Send it by text, email or from your own app.',
    how2_t: 'The person goes through it on their phone',
    how2_d:
      'Consent, liveness, both sides of the ID card; an e-Devlet document if your workflow asks for one. It takes a few minutes.',
    how3_t: 'Get the decision and the evidence',
    how3_d:
      'A signed webhook and a verification record arrive. What the machine can’t decide is reviewed by your team or by our back office.',
    what_title: 'What it checks',
    what1_t: 'Liveness and face',
    what1_d:
      'The person is asked for random movements, recorded frame by frame. The face is also compared on the server with the photo on the ID card.',
    what2_t: 'Turkish ID card',
    what2_d:
      'The MRZ on the back is read, its check digits and the ID number algorithm are checked, and it is compared with the front.',
    what3_t: 'e-Devlet documents',
    what3_d:
      'Residence and population register; criminal record only with compliance approval. Our back office checks each document with e-Devlet’s barcode verification, bound to the person’s ID number.',
    what4_t: 'Review console',
    what4_d:
      'A session’s frames, card images and checks on one screen. Your team decides, or you choose managed review; every view is logged.',
    levels_title: 'Assurance levels',
    levels_lede:
      'Every result carries the level it reached. Your workflow asks for a level; a session that can’t reach it is never approved quietly at a lower one, it goes to review or is declined.',
    lv_col_level: 'Level',
    lv_col_proves: 'What it proves',
    lv_col_status: 'Status',
    lv1: 'The live protocol was followed, the card data is consistent, and a person reviewed the evidence.',
    lv2: 'Also, face match and liveness were recomputed on the server from the stored frames.',
    lv3: 'Also, the card’s chip was read and its signature chained to the state’s certificate.',
    lv4: 'Also, a population registry lookup or a recorded video call with a trained agent.',
    st_now: 'Today',
    st_next: 'In preparation',
    st_planned: 'Planned',
    st_enterprise: 'With an enterprise installation',
    sec_title: 'Security and KVKK',
    sec_lede:
      'Identity data is one of the heaviest responsibilities a company carries. So we keep little evidence, encrypt it, and delete it when its time comes.',
    sec1_t: 'Encrypted in the EU',
    sec1_d:
      'Images are stored in EU-jurisdiction storage, encrypted with AES-256-GCM and a separate key per session. ID card photos are sent to Anthropic in the USA to be read; Anthropic may keep them for up to 30 days.',
    sec2_t: 'No face template',
    sec2_d: 'Faces are compared on the spot; no biometric template is kept anywhere.',
    sec3_t: 'Retention is yours',
    sec3_d:
      'Per workflow: 30 days, 7 days, or deleted at the decision. An API to erase a person or a session.',
    sec4_t: 'A record that can’t be changed',
    sec4_d: 'Every action is written to a hash-chained audit log, which holds no personal data.',
    sec5_t: 'The server decides',
    sec5_d:
      'Scores computed in the browser are kept only as claims; they can never approve on their own.',
    sec6_t: 'No trackers',
    sec6_d:
      'No advertising or analytics trackers. Everything, fonts included, comes from our own servers.',
    sec_agreement: 'Read the service and data processing agreement',
    dev_title: 'For developers',
    dev_lede: 'Three calls and one webhook. Try it in the sandbox first, with no real identity.',
    dev1: 'Create a session and send the person to the link it returns.',
    dev2: 'Receive the result by a signed webhook (HMAC-SHA256).',
    dev3: 'Verify the record that comes with every decision (JWS, ES256) offline.',
    dev4: 'In the sandbox, special subject names walk through approval, review and decline.',
    dev_guide: 'API reference',
    price_title: 'Pricing',
    price_lede:
      'No setup fee. Verifications included in the monthly fee, then per verification. Prices exclude VAT.',
    per_month: '/ month',
    free: 'Free',
    incl: '{n} verifications a month included',
    over: 'Then {p} each',
    managed: 'Review by our back office, {p} each',
    own_review: 'Review by your own team',
    docs_res: 'Residence and population register documents',
    layer1: 'Layer 1 · live face check',
    layer2: 'Layer 2 · face and ID card, automatic',
    layer3: 'Layer 3 · e-Devlet documents and back-office approval',
    layer_each: '{l}, {p} each',
    seats: '{n} team members',
    choose: 'Start with this plan',
    ent_name: 'Enterprise',
    ent_price: 'By agreement',
    ent1: 'Criminal record documents (with compliance approval)',
    ent2: 'Managed review and a service level',
    ent3: 'Contract pricing, paid by invoice',
    ent_cta: 'Write to us',
    paypal: 'The service is a draft: no fees are charged now; the prices are planned for launch.',
    draft:
      'Draft service: 2earl KYC is not launched yet and is for trying out only. No fees are charged; do not use it to verify your real customers or to meet a legal obligation.',
    faq_title: 'Questions',
    q1: 'Can banks use it for remote customer onboarding?',
    a1: 'Not on its own. BDDK’s remote identification rule requires a video call with a trained customer representative. 2earl KYC works without an agent; it can do the checks and collect documents before that call.',
    q2: 'Does the person need to install an app?',
    a2: 'No. The link opens in the phone’s browser; camera permission is enough.',
    q3: 'Where is data kept, and for how long?',
    a3: 'Images stay encrypted in the EU; ID card photos are sent to Anthropic in the USA to be read and may stay there for up to 30 days. By default they are kept for 30 days after the decision; per workflow you can make it 7 days or delete them at the decision. The decision and reason codes stay for as long as the agreement says.',
    q4: 'Do you verify that the ID card is genuine?',
    a4: 'We don’t read the card’s chip today, so the result says “authenticity not checked”. We check that the card data is consistent, liveness and the face match, and show anything doubtful to a person. Chip reading is planned.',
    q5: 'Can our own team do the reviews?',
    a5: 'Yes. By default your team reviews in the dashboard. With the İşletme plan you can choose our back office instead.',
    q6: 'How do I try it?',
    a6: 'Sign in with your 2earl account, add your company and choose the Deneme plan: 25 verifications a month for free, no card needed.',
    end_title: 'Run your first verification today.',
    end_lede: 'Opening an account takes a few minutes. Our team is here for your questions.',
    footer_support: 'Support',
    footer_hours: 'Hours',
    footer_legal: 'Agreement',
    footer_staff: '2earl staff',
    footer_operator: 'Operator',
    footer_part: 'A 2earl service.',
  },
} as const;

type Key = keyof (typeof T)['tr'];

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (ch) =>
    ch === '&'
      ? '&amp;'
      : ch === '<'
        ? '&lt;'
        : ch === '>'
          ? '&gt;'
          : ch === '"'
            ? '&quot;'
            : '&#39;',
  );

/** The language for a request: `?lang=` wins; otherwise Turkish unless the browser asks for no Turkish at all. */
export function pickLang(query: string | undefined, acceptLanguage: string | null): Lang {
  if (query === 'en' || query === 'tr') return query;
  const al = (acceptLanguage ?? '').toLowerCase();
  if (al === '' || /(^|,)\s*tr\b/.test(al)) return 'tr';
  return 'en';
}

export function sealSvg(cls: string, rim = true): string {
  const parts = seal(rim)
    .map(
      (s) =>
        `<${s.tag}${Object.entries(s.attrs)
          .map(([k, v]) => ` ${k}="${esc(v)}"`)
          .join('')}/>`,
    )
    .join('');
  return `<svg class="${cls}" viewBox="0 0 100 100" aria-hidden="true" focusable="false">${parts}</svg>`;
}

const TICK =
  '<svg class="tick" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M3 8.5 6.5 12 13 4.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const DASH =
  '<svg class="tick" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M4 8h8" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';

function money(minor: number, currency: string, lang: Lang): string {
  return new Intl.NumberFormat(lang === 'tr' ? 'tr-TR' : 'en-GB', {
    style: 'currency',
    currency,
    minimumFractionDigits: minor % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(minor / 100);
}

function planCard(p: LandingPlan, t: (k: Key) => string, lang: Lang, featured: boolean): string {
  let prices: {
    session?: number;
    managed_review?: number;
    layers?: Partial<Record<'1' | '2' | '3', number>>;
  } = {};
  let features: { review_modes?: string[]; documents?: string[]; seats?: number } = {};
  try {
    prices = JSON.parse(p.prices) as typeof prices;
    features = JSON.parse(p.features) as typeof features;
  } catch {
    /* a malformed plan still shows its name and fee */
  }
  const lines: string[] = [
    t('incl').replace('{n}', p.included_sessions.toLocaleString(lang === 'tr' ? 'tr-TR' : 'en-GB')),
  ];
  // Layers (CONTRACTS §26): what the plan verifies, each with its price when it has one.
  const layers = featuresOf(features).layers;
  const layerPrices = prices.layers ?? {};
  const priced = layers.some((l) => layerPrices[String(l) as '1'] !== undefined);
  for (const l of layers) {
    const name = t(`layer${l}` as Key);
    const price = layerPrices[String(l) as '1'];
    lines.push(
      price === undefined
        ? name
        : t('layer_each')
            .replace('{l}', name)
            .replace('{p}', money(price, p.currency, lang)),
    );
  }
  if (p.monthly_fee_minor > 0 && prices.session && !priced)
    lines.push(t('over').replace('{p}', money(prices.session, p.currency, lang)));
  if (!features.review_modes || features.review_modes.includes('tenant')) {
    lines.push(t('own_review'));
  }
  if (features.review_modes?.includes('managed') && prices.managed_review)
    lines.push(t('managed').replace('{p}', money(prices.managed_review, p.currency, lang)));
  if (features.documents?.some((d) => d === 'residence' || d === 'population_register'))
    lines.push(t('docs_res'));
  if (features.seats) lines.push(t('seats').replace('{n}', String(features.seats)));
  const fee = p.monthly_fee_minor === 0 ? t('free') : money(p.monthly_fee_minor, p.currency, lang);
  return `<article class="plan${featured ? ' featured' : ''}">
<h3>${esc(p.name)}</h3>
<p class="fee"><span class="amount">${esc(fee)}</span>${p.monthly_fee_minor > 0 ? ` <span class="per">${esc(t('per_month'))}</span>` : ''}</p>
<ul class="checks">${lines.map((l) => `<li>${TICK}<span>${esc(l)}</span></li>`).join('')}</ul>
<a class="btn ${featured ? 'action' : 'outline'} block" href="/signup">${esc(t('choose'))}</a>
</article>`;
}

export function landingHtml(d: LandingData): string {
  const lang = d.lang;
  const t = (k: Key) => T[lang][k];
  const s = (k: Key) => esc(t(k));
  const other = lang === 'tr' ? 'en' : 'tr';
  const mail = `mailto:${encodeURIComponent(d.support.email).replace('%40', '@')}`;
  const paid = d.plans.filter((p) => p.monthly_fee_minor > 0);
  const featuredName = paid[paid.length - 1]?.name ?? null;
  const plans = d.plans.map((p) => planCard(p, t, lang, p.name === featuredName)).join('');
  const enterprise = `<article class="plan enterprise">
<h3>${s('ent_name')}</h3>
<p class="fee"><span class="amount">${s('ent_price')}</span></p>
<ul class="checks">${(['ent1', 'ent2', 'ent3'] as const).map((k) => `<li>${TICK}<span>${s(k)}</span></li>`).join('')}</ul>
<a class="btn outline block" href="${esc(mail)}">${s('ent_cta')}</a>
</article>`;
  const row = (title: Key, detail: Key, ok: boolean) => `<li class="${ok ? 'ok' : 'na'}">
<span class="mark-ico">${ok ? TICK : DASH}</span>
<span class="what"><strong>${s(title)}</strong><span>${s(detail)}</span></span>
<span class="state">${s(ok ? 'rec_ok' : 'rec_not_done')}</span></li>`;
  const card = (title: Key, body: Key) =>
    `<article class="tile"><h3>${s(title)}</h3><p>${s(body)}</p></article>`;
  const level = (code: string, proves: Key, status: Key, now: boolean) =>
    `<tr${now ? ' class="now"' : ''}><th scope="row"><span class="lv">${code}</span></th><td>${s(proves)}</td><td><span class="pill${now ? ' good' : ''}">${s(status)}</span></td></tr>`;
  const faq = (q: Key, a: Key) => `<details><summary>${s(q)}</summary><p>${s(a)}</p></details>`;

  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${s('title')}</title>
<meta name="description" content="${s('description')}">
<meta name="theme-color" content="#13294b">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="alternate" hreflang="tr" href="/?lang=tr">
<link rel="alternate" hreflang="en" href="/?lang=en">
<link rel="preload" href="/site/readex-pro-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/site/site.css">
</head>
<body>
<a class="skip" href="#main">${s('skip')}</a>
${(d.draft ?? DRAFT) ? `<p class="draft-strip" role="note">${s('draft')}</p>` : ''}
<header class="top">
<div class="wrap bar">
<a class="brand" href="/?lang=${lang}">${sealSvg('brand-mark')}<span class="brand-name">2earl <span>KYC</span></span></a>
<nav class="nav" aria-label="${lang === 'tr' ? 'Bölümler' : 'Sections'}">
<a href="#how">${s('nav_how')}</a><a href="#what">${s('nav_what')}</a><a href="#security">${s('nav_security')}</a><a href="/docs?lang=${lang}">${s('nav_dev')}</a><a href="#pricing">${s('nav_pricing')}</a>
</nav>
<div class="actions">
<a class="lang" href="/?lang=${other}" hreflang="${other}" lang="${other}">${s('other_lang')}</a>
<a class="btn ghost" href="/console">${s('sign_in')}</a>
<a class="btn action" href="/signup">${s('start')}</a>
</div>
</div>
</header>
<main id="main">
<section class="hero">
<div class="wrap hero-grid">
<div class="hero-text">
<p class="eyebrow">${s('eyebrow')}</p>
<h1><span>${s('h1a')}</span> <span class="accent">${s('h1b')}</span></h1>
<p class="lede">${s('lede')}</p>
<div class="cta"><a class="btn action lg" href="/signup">${s('start')}</a><a class="btn on-dark lg" href="${esc(mail)}">${s('talk')}</a></div>
<ul class="facts">${(['fact1', 'fact2', 'fact3'] as const).map((k) => `<li>${TICK}<span>${s(k)}</span></li>`).join('')}</ul>
</div>
<figure class="record" aria-label="${s('rec_title')} (${s('rec_sample')})">
<div class="record-head"><span>${s('rec_title')}</span><span class="sample">${s('rec_sample')}</span></div>
<p class="record-ref"><span>ses_01KQ7M3B9X</span><span>KYC-7F3A21C0</span></p>
<ol class="record-rows">
${row('rec_live', 'rec_live_d', true)}
${row('rec_card', 'rec_card_d', true)}
${row('rec_doc', 'rec_doc_d', true)}
${row('rec_chip', 'rec_chip_d', false)}
</ol>
<dl class="record-foot">
<div><dt>${s('rec_decision')}</dt><dd class="approved">${s('rec_approved')}</dd></div>
<div><dt>${s('rec_level')}</dt><dd>AL1 · ${s('rec_reviewed')}</dd></div>
</dl>
${sealSvg('stamp')}
</figure>
</div>
</section>

<section class="why" aria-labelledby="why-t">
<div class="wrap">
<h2 id="why-t">${s('why_title')}</h2>
<p class="section-lede">${s('why_lede')}</p>
<div class="grid-3">${card('why1_t', 'why1_d')}${card('why2_t', 'why2_d')}${card('why3_t', 'why3_d')}</div>
</div>
</section>

<section id="how" class="how" aria-labelledby="how-t">
<div class="wrap">
<h2 id="how-t">${s('how_title')}</h2>
<ol class="steps">
<li><span class="n">1</span><h3>${s('how1_t')}</h3><p>${s('how1_d')}</p></li>
<li><span class="n">2</span><h3>${s('how2_t')}</h3><p>${s('how2_d')}</p></li>
<li><span class="n">3</span><h3>${s('how3_t')}</h3><p>${s('how3_d')}</p></li>
</ol>
</div>
</section>

<section id="what" class="what" aria-labelledby="what-t">
<div class="wrap">
<h2 id="what-t">${s('what_title')}</h2>
<div class="grid-2">${card('what1_t', 'what1_d')}${card('what2_t', 'what2_d')}${card('what3_t', 'what3_d')}${card('what4_t', 'what4_d')}</div>
<div class="levels">
<h3>${s('levels_title')}</h3>
<p>${s('levels_lede')}</p>
<div class="table-box"><table>
<thead><tr><th scope="col">${s('lv_col_level')}</th><th scope="col">${s('lv_col_proves')}</th><th scope="col">${s('lv_col_status')}</th></tr></thead>
<tbody>
${level('AL1', 'lv1', 'st_now', true)}
${level('AL2', 'lv2', 'st_next', false)}
${level('AL3', 'lv3', 'st_planned', false)}
${level('AL4', 'lv4', 'st_enterprise', false)}
</tbody></table></div>
</div>
</div>
</section>

<section id="security" class="security" aria-labelledby="sec-t">
<div class="wrap">
<h2 id="sec-t">${s('sec_title')}</h2>
<p class="section-lede">${s('sec_lede')}</p>
<div class="grid-3">${card('sec1_t', 'sec1_d')}${card('sec2_t', 'sec2_d')}${card('sec3_t', 'sec3_d')}${card('sec4_t', 'sec4_d')}${card('sec5_t', 'sec5_d')}${card('sec6_t', 'sec6_d')}</div>
<p class="more"><a href="/legal/agreement">${s('sec_agreement')} →</a></p>
</div>
</section>

<section id="developers" class="dev" aria-labelledby="dev-t">
<div class="wrap dev-grid">
<div>
<h2 id="dev-t">${s('dev_title')}</h2>
<p class="section-lede">${s('dev_lede')}</p>
<ul class="checks">${(['dev1', 'dev2', 'dev3', 'dev4'] as const).map((k) => `<li>${TICK}<span>${s(k)}</span></li>`).join('')}</ul>
<p class="more"><a href="/docs?lang=${lang}">${s('dev_guide')} →</a></p>
</div>
<pre class="code" tabindex="0" aria-label="curl"><code><span class="c"># POST /v1/sessions</span>
curl https://kyc.2earl.com/v1/sessions \\
  -H "Authorization: Bearer $TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{"subject_ref":"customer-1042","locale":"${lang}"}'

<span class="c"># 201 Created</span>
{
  "id": "ses_01KQ7M3B9X…",
  "state": "created",
  "url": "https://kyc.2earl.com/s/…",
  "expires_at": "…"
}

<span class="c"># webhook: session.completed</span>
{ "type": "session.completed",
  "data": { "session": {
    "decision": "approved",
    "assurance_level": "AL1",
    "reviewed": true,
    "attestation": "eyJhbGciOiJFUzI1NiIs…" } } }</code></pre>
</div>
</section>

<section id="pricing" class="pricing" aria-labelledby="price-t">
<div class="wrap">
<h2 id="price-t">${s('price_title')}</h2>
<p class="section-lede">${s('price_lede')}</p>
<div class="plans">${plans}${enterprise}</div>
<p class="fine">${s('paypal')}</p>
</div>
</section>

<section class="faq" aria-labelledby="faq-t">
<div class="wrap narrow">
<h2 id="faq-t">${s('faq_title')}</h2>
${faq('q1', 'a1')}${faq('q2', 'a2')}${faq('q3', 'a3')}${faq('q4', 'a4')}${faq('q5', 'a5')}${faq('q6', 'a6')}
</div>
</section>

<section class="closing">
<div class="wrap closing-grid">
<div><h2>${s('end_title')}</h2><p>${s('end_lede')}</p></div>
<div class="cta"><a class="btn action lg" href="/signup">${s('start')}</a><a class="btn on-dark lg" href="${esc(mail)}">${s('talk')}</a></div>
</div>
</section>
</main>
<footer class="foot">
<div class="wrap foot-grid">
<div class="foot-brand">${sealSvg('brand-mark')}<div><strong>2earl KYC</strong><span>${s('footer_part')}</span>${d.operator ? `<span>${s('footer_operator')}: ${esc(d.operator)}</span>` : ''}</div></div>
<dl>
<div><dt>${s('footer_support')}</dt><dd><a href="${esc(mail)}">${esc(d.support.email)}</a></dd></div>
<div><dt>${s('footer_hours')}</dt><dd>${esc(d.support.hours)}</dd></div>
</dl>
<nav class="foot-links" aria-label="${lang === 'tr' ? 'Bağlantılar' : 'Links'}">
<a href="/legal/agreement">${s('footer_legal')}</a>
<a href="/docs?lang=${lang}">${s('dev_guide')}</a>
<a href="https://2earl.com">2earl.com</a>
<a href="/start">${s('footer_staff')}</a>
</nav>
</div>
</footer>
</body>
</html>`;
}
