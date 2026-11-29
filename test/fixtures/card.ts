import { type Person, mrzOf } from './people';

/**
 * What the Claude API answers for two photos of a synthetic person's card (src/adapters/
 * card-reader.ts). No image is looked at: the tests decide what the reader "saw".
 */
export function cardAnswer(
  p: Person,
  over: Partial<{
    is_id_card: boolean;
    is_turkish_national_id: boolean;
    readable: boolean;
    problems: string[];
    front_problems: string[];
    back_problems: string[];
    mrz: string[];
    front: Record<string, string>;
    screen_or_print: boolean;
    signs_of_editing: boolean;
  }> = {},
) {
  return {
    id: 'msg_test',
    type: 'message',
    role: 'assistant',
    model: 'test',
    stop_reason: 'tool_use',
    content: [
      {
        type: 'tool_use',
        id: 'toolu_test',
        name: 'report_card',
        input: {
          is_id_card: true,
          is_turkish_national_id: true,
          readable: true,
          front_problems: [],
          back_problems: [],
          front: {
            tckn: p.tckn,
            surname: p.surname,
            given_names: p.given_names,
            birth_date: p.birth_date,
            expiry_date: p.expiry_date,
            document_number: p.document_number,
          },
          mrz: mrzOf(p),
          screen_or_print: false,
          signs_of_editing: false,
          ...over,
        },
      },
    ],
  };
}

/** The second, MRZ-only reading (CCR-23): `lines`, or "could not read" when null. */
export function mrzAnswer(lines: string[] | null) {
  return {
    id: 'msg_test_mrz',
    type: 'message',
    role: 'assistant',
    model: 'test',
    stop_reason: 'tool_use',
    content: [
      {
        type: 'tool_use',
        id: 'toolu_test_mrz',
        name: 'report_mrz',
        input: lines ? { readable: true, lines } : { readable: false },
      },
    ],
  };
}

/** An e-Devlet document's QR text (synthetic barcode) and its `X-Document-QR` header value. */
export const QR_TEXT = 'https://www.turkiye.gov.tr/belge-dogrulama?belgeNo=NV03-TEST-TEST-TEST';
export const QR_HEADER = btoa(QR_TEXT).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
