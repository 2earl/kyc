/**
 * The texts in force until the operator publishes its own (CCR-26). They are the texts the code
 * carried before texts became configurable, so a consent or an acceptance recorded under one of
 * these versions still points to exactly what was shown:
 * - the agreement 2026-11-28 (src/legal.ts), word for word, now superseded by 2026-11-30;
 * - the three consent sentences of the capture app (client/i18n.ts), word for word;
 * - the privacy notice, which the capture app only announced as a draft ("TASLAK") until now:
 *   a full KVKK art. 10 notice, written for counsel to review (not reviewed by a lawyer).
 * Since 2026-11-30 the service is a draft (src/stage.ts): the agreement and the notice say so and
 * name Anthropic as the card reader abroad; the earlier built-in versions are kept in
 * `BUILTIN_SUPERSEDED`.
 */
import type { LegalDoc } from './domain/legal-text';
import {
  type Section,
  en as agreementEn,
  enDraft as agreementEnDraft,
  tr as agreementTr,
  trDraft as agreementTrDraft,
} from './legal';

export interface LegalText {
  doc: LegalDoc;
  version: string;
  title_tr: string;
  title_en: string;
  body_tr: string;
  body_en: string;
  /** Built into the code: no row in `legal_texts`. */
  builtin: boolean;
  /** Seconds; null for built-in texts. */
  published_at: number | null;
}

const markup = (sections: Section[]) =>
  sections.map(([title, ps]) => [`## ${title}`, ...ps].join('\n\n')).join('\n\n');

const OP = '{{operator_name}}';
const SUPPORT = '{{support_email}} ({{support_hours}})';

const AGREEMENT_2026_11_28: LegalText = {
  doc: 'agreement',
  version: '2026-11-28',
  title_tr: '2earl KYC · Hizmet ve Veri İşleme Sözleşmesi',
  title_en: 'Service and Data Processing Agreement',
  body_tr: markup(agreementTr(OP, SUPPORT)),
  body_en: markup(agreementEn(OP, SUPPORT)),
  builtin: true,
  published_at: null,
};

/** The draft service (2026-11-30): draft clause, no payment, Anthropic as sub-processor. */
const AGREEMENT: LegalText = {
  ...AGREEMENT_2026_11_28,
  version: '2026-11-30',
  body_tr: markup(agreementTrDraft(OP, SUPPORT)),
  body_en: markup(agreementEnDraft(OP, SUPPORT)),
};

const NOTICE_TR_2026_11_29 = `## Veri sorumlusu
Bu kimlik doğrulamasını sizden {{controller}} istemektedir. 6698 sayılı Kişisel Verilerin Korunması Kanunu (KVKK) bakımından kişisel verilerinizin veri sorumlusu {{controller}}’dir. Doğrulama hizmetini {{controller}} adına {{operator_name}} veri işleyen olarak sunar.

## Hangi verileri işliyoruz
- Yüzünüzün kamera görüntüleri ve canlılık kontrolü sırasındaki hareketlerinizin ölçümleri (biyometrik veri).
- Doğrulama kimlik kartı içeriyorsa: T.C. kimlik kartınızın iki yüzünün fotoğrafı ve kartta yazan bilgiler (ad, soyad, T.C. kimlik numarası, doğum tarihi, cinsiyet, belge numarası, geçerlilik tarihi).
- İstenirse e-Devlet’ten indirdiğiniz belgeler.
- Cihaz ve oturum bilgileri (tarayıcı türü, kamera adı, işlem zamanları).

## Amaç ve hukuki sebep
Verileriniz yalnızca kimliğinizin uzaktan doğrulanması ve bunun kaydının tutulması amacıyla işlenir. Biyometrik veriler özel nitelikli kişisel veridir ve açık rızanıza dayanılarak işlenir (KVKK m. 6). Diğer veriler, {{controller}} ile kurmak istediğiniz ilişki ve {{controller}}’in hukuki yükümlülükleri kapsamında işlenir (KVKK m. 5).

## Aktarım
Hizmet, Avrupa Birliği içindeki veri merkezlerinde çalışır (Cloudflare, Inc.). Doğrulama kimlik kartı içeriyorsa kartınızın fotoğrafları, okunmaları için yurt dışındaki hizmet sağlayıcıya ({{card_reader_provider}}) aktarılır; bu sağlayıcı görüntüleri saklamaz. Yurt dışına aktarım açık rızanıza dayanır (KVKK m. 9). Verileriniz başka hiçbir amaçla paylaşılmaz ve satılmaz.

## Saklama
Görüntüler ve belgeler {{controller}}’in seçtiği süre kadar saklanır (en çok {{retention_standard_days}} gün) ve ardından geri döndürülemez biçimde silinir. Doğrulamanın sonucu ve denetim kayıtları görüntü içermeden saklanır.

## Haklarınız
KVKK m. 11 uyarınca verilerinizin işlenip işlenmediğini öğrenme, bilgi isteme, düzeltilmesini veya silinmesini isteme, aktarıldığı kişileri öğrenme, itiraz etme ve zararınızın giderilmesini isteme haklarına sahipsiniz. Başvurularınızı {{controller}}’e yapabilirsiniz; hizmetle ilgili sorular için: {{support_email}}.

## Rızanızı geri almak
Açık rızanızı vermek zorunda değilsiniz ve dilediğiniz zaman geri alabilirsiniz; bu durumda doğrulama uzaktan yapılamaz ve {{controller}} size başka bir yol sunar.`;

const NOTICE_EN_2026_11_29 = `## Data controller
{{controller}} has asked you to verify your identity. Under the Turkish Personal Data Protection Law No. 6698 (KVKK), {{controller}} is the controller of your personal data. {{operator_name}} provides the verification service as a processor on behalf of {{controller}}.

## What we process
- Camera images of your face and measurements of your movements during the liveness check (biometric data).
- If the verification includes your ID card: photos of both sides of your T.C. identity card and the details printed on it (name, surname, T.C. identity number, date of birth, sex, document number, expiry date).
- If asked, documents you download from e-Devlet.
- Device and session information (browser type, camera name, times of each step).

## Purpose and legal basis
Your data is processed only to verify your identity remotely and to keep a record of that verification. Biometric data is special-category personal data and is processed on the basis of your explicit consent (KVKK art. 6). Other data is processed for the relationship you want to enter with {{controller}} and its legal obligations (KVKK art. 5).

## Transfers
The service runs in data centres in the European Union (Cloudflare, Inc.). If the verification includes your ID card, the photos of the card are transferred to a service provider abroad ({{card_reader_provider}}) to be read; that provider does not keep the images. The transfer abroad rests on your explicit consent (KVKK art. 9). Your data is not shared for any other purpose and is never sold.

## Retention
Images and documents are kept for the period {{controller}} chose (at most {{retention_standard_days}} days) and then deleted irreversibly. The result of the verification and the audit records are kept without images.

## Your rights
Under KVKK art. 11 you may learn whether your data is processed, ask for information, ask for it to be corrected or deleted, learn who it was transferred to, object, and claim compensation for damage. Send requests to {{controller}}; for questions about the service: {{support_email}}.

## Withdrawing consent
You do not have to give your explicit consent and may withdraw it at any time; the verification then cannot be done remotely and {{controller}} offers you another way.`;

/**
 * notice-2026-11-30: the draft service. Corrects the 2026-11-29 text, which said the card reader
 * keeps no images (Anthropic keeps API inputs up to 30 days unless zero retention is agreed) and
 * named explicit consent as the basis of the transfer abroad (since 1 Sep 2024 consent covers only
 * incidental transfers; regular ones need the Board's standard contract).
 */
const NOTICE_TR = `## Taslak hizmet
2earl KYC taslak aşamasındadır: henüz ticari olarak yayında değildir ve yalnız deneme içindir. Bu metin bir hukukçu tarafından henüz incelenmemiştir.

## Veri sorumlusu
Bu kimlik doğrulamasını sizden {{controller}} istemektedir. 6698 sayılı Kişisel Verilerin Korunması Kanunu (KVKK) bakımından kişisel verilerinizin veri sorumlusu {{controller}}’dir. Doğrulama hizmetini {{controller}} adına {{operator_name}} veri işleyen olarak sunar.

## Hangi verileri işliyoruz
- Yüzünüzün kamera görüntüleri ve canlılık kontrolü sırasındaki hareketlerinizin ölçümleri (biyometrik veri).
- Doğrulama kimlik kartı içeriyorsa: T.C. kimlik kartınızın iki yüzünün fotoğrafı ve kartta yazan bilgiler (ad, soyad, T.C. kimlik numarası, doğum tarihi, cinsiyet, belge numarası, geçerlilik tarihi).
- İstenirse e-Devlet’ten indirdiğiniz belgeler.
- Cihaz ve oturum bilgileri (tarayıcı türü, kamera adı, işlem zamanları).

## Amaç ve hukuki sebep
Verileriniz yalnızca kimliğinizin uzaktan doğrulanması ve bunun kaydının tutulması amacıyla işlenir. Biyometrik veriler özel nitelikli kişisel veridir ve açık rızanıza dayanılarak işlenir (KVKK m. 6). Diğer veriler, {{controller}} ile kurmak istediğiniz ilişki ve {{controller}}’in hukuki yükümlülükleri kapsamında işlenir (KVKK m. 5).

## Aktarım
Verileriniz Avrupa Birliği içindeki veri merkezlerinde saklanır; hizmet Cloudflare, Inc. altyapısında çalışır ve istekler size yakın Cloudflare konumlarında işlenir. Doğrulama kimlik kartı içeriyorsa kartınızın fotoğrafları, okunmaları için ABD’deki {{card_reader_provider}} şirketine gönderilir. Bu şirket görüntüleri kendi kurallarına göre en çok 30 gün saklayabilir; kötüye kullanım şüphesiyle işaretlenen içerik daha uzun saklanabilir. Bunlar KVKK m. 9 kapsamında yurt dışına aktarımdır ve Kurulun ilan ettiği standart sözleşmelerle yapılacaktır; hizmet taslak aşamasında olduğundan bu sözleşmeler henüz yapılmamıştır. Verileriniz başka hiçbir amaçla paylaşılmaz ve satılmaz.

## Saklama
Görüntüler ve belgeler {{controller}}’in seçtiği süre kadar saklanır (en çok {{retention_standard_days}} gün) ve ardından geri döndürülemez biçimde silinir. Doğrulamanın sonucu ve denetim kayıtları görüntü içermeden saklanır.

## Haklarınız
KVKK m. 11 uyarınca verilerinizin işlenip işlenmediğini öğrenme, bilgi isteme, düzeltilmesini veya silinmesini isteme, aktarıldığı kişileri öğrenme, itiraz etme ve zararınızın giderilmesini isteme haklarına sahipsiniz. Başvurularınızı {{controller}}’e yapabilirsiniz; hizmetle ilgili sorular için: {{support_email}}.

## Rızanızı geri almak
Açık rızanızı vermek zorunda değilsiniz ve dilediğiniz zaman geri alabilirsiniz; bu durumda doğrulama uzaktan yapılamaz ve {{controller}} size başka bir yol sunar.`;

const NOTICE_EN = `## Draft service
2earl KYC is a draft: it is not commercially launched and is for trying out only. This text has not been reviewed by a lawyer yet.

## Data controller
{{controller}} has asked you to verify your identity. Under the Turkish Personal Data Protection Law No. 6698 (KVKK), {{controller}} is the controller of your personal data. {{operator_name}} provides the verification service as a processor on behalf of {{controller}}.

## What we process
- Camera images of your face and measurements of your movements during the liveness check (biometric data).
- If the verification includes your ID card: photos of both sides of your T.C. identity card and the details printed on it (name, surname, T.C. identity number, date of birth, sex, document number, expiry date).
- If asked, documents you download from e-Devlet.
- Device and session information (browser type, camera name, times of each step).

## Purpose and legal basis
Your data is processed only to verify your identity remotely and to keep a record of that verification. Biometric data is special-category personal data and is processed on the basis of your explicit consent (KVKK art. 6). Other data is processed for the relationship you want to enter with {{controller}} and its legal obligations (KVKK art. 5).

## Transfers
Your data is stored in data centres in the European Union; the service runs on the infrastructure of Cloudflare, Inc. and requests are processed at Cloudflare locations near you. If the verification includes your ID card, the photos of the card are sent to {{card_reader_provider}} in the USA to be read. Under its own rules that company may keep the images for up to 30 days; content flagged for suspected misuse may be kept longer. These are transfers abroad under KVKK art. 9 and are to be made under the Board’s standard contracts; because the service is a draft, these contracts have not been concluded yet. Your data is not shared for any other purpose and is never sold.

## Retention
Images and documents are kept for the period {{controller}} chose (at most {{retention_standard_days}} days) and then deleted irreversibly. The result of the verification and the audit records are kept without images.

## Your rights
Under KVKK art. 11 you may learn whether your data is processed, ask for information, ask for it to be corrected or deleted, learn who it was transferred to, object, and claim compensation for damage. Send requests to {{controller}}; for questions about the service: {{support_email}}.

## Withdrawing consent
You do not have to give your explicit consent and may withdraw it at any time; the verification then cannot be done remotely and {{controller}} offers you another way.`;

export const BUILTIN: Readonly<Record<LegalDoc, LegalText>> = {
  agreement: AGREEMENT,
  privacy_notice: {
    doc: 'privacy_notice',
    version: 'notice-2026-11-30',
    title_tr: 'Kişisel verilerinizin işlenmesi hakkında aydınlatma metni',
    title_en: 'Privacy notice',
    body_tr: NOTICE_TR,
    body_en: NOTICE_EN,
    builtin: true,
    published_at: null,
  },
  consent_face: {
    doc: 'consent_face',
    version: 'consent-face-2026-11-draft',
    title_tr: '',
    title_en: '',
    body_tr: 'Yüzümün görüntülerinin, kimlik doğrulama amacıyla işlenmesine açık rıza veriyorum.',
    body_en:
      'I explicitly consent to the processing of images of my face for identity verification.',
    builtin: true,
    published_at: null,
  },
  consent_card: {
    doc: 'consent_card',
    version: 'consent-2026-11b-draft',
    title_tr: '',
    title_en: '',
    body_tr:
      'Yüzümün ve kimlik kartımın görüntülerinin, kimlik doğrulama amacıyla işlenmesine açık rıza veriyorum. Kimlik kartımın fotoğraflarının, okunması için yurt dışındaki bir hizmet sağlayıcıya (Anthropic) aktarılmasına da açık rıza veriyorum.',
    body_en:
      'I explicitly consent to the processing of images of my face and ID card for identity verification, including the transfer of my ID card photos to a service provider abroad (Anthropic) to read them.',
    builtin: true,
    published_at: null,
  },
  consent_document: {
    doc: 'consent_document',
    version: 'docconsent-2026-11-draft',
    title_tr: '',
    title_en: '',
    body_tr:
      'Bu belge özel nitelikli kişisel veri içerir. Yalnızca bu doğrulama için ve yalnızca kayıt olup olmadığı bilgisiyle sınırlı olarak işlenmesine ayrıca açık rıza veriyorum.',
    body_en:
      'This document contains special-category personal data. I give separate explicit consent to its processing for this verification only, limited to whether a record exists.',
    builtin: true,
    published_at: null,
  },
};

/**
 * Built-in versions that were in force before the current built-in one. Kept word for word so a
 * consent or an acceptance recorded under them still points to exactly what was shown.
 */
export const BUILTIN_SUPERSEDED: Readonly<Partial<Record<LegalDoc, readonly LegalText[]>>> = {
  agreement: [AGREEMENT_2026_11_28],
  privacy_notice: [
    {
      doc: 'privacy_notice',
      version: 'notice-2026-11-29',
      title_tr: 'Kişisel verilerinizin işlenmesi hakkında aydınlatma metni',
      title_en: 'Privacy notice',
      body_tr: NOTICE_TR_2026_11_29,
      body_en: NOTICE_EN_2026_11_29,
      builtin: true,
      published_at: null,
    },
  ],
};

/** Versions the capture app sent before texts were configurable (client/i18n.ts). */
export const LEGACY_VERSIONS: Readonly<Partial<Record<LegalDoc, readonly string[]>>> = {
  privacy_notice: ['notice-2026-11-draft'],
};
