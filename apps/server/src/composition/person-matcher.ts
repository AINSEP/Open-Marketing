/** Finds and removes one person's details in free text. Only a full email, phone or two-word name counts:
 * a lone first name also occurs in ordinary sentences. */
export type PersonDetails = { emails: readonly string[]; phones: readonly string[]; names: readonly string[];
    /** True for an address the person used to have. Its text is not stored, so each candidate is asked about. */
    retired?: (required: { kind: 'email' | 'phone'; value: string }) => boolean };
export type PersonMatcher = ReturnType<typeof createPersonMatcher>;
/** Stands where the details were; needs no translation. */
export const erasedMark = '[—]';

const escaped = ({ value }: { value: string }) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function emailPattern({ email }: { email: string }): RegExp {
    return new RegExp(`(?<![\\p{L}\\p{N}._%+-])${escaped({ value: email })}(?![\\p{L}\\p{N}_%+-]|\\.[\\p{L}\\p{N}])`, 'giu');
}
function namePatterns({ name }: { name: string }): RegExp[] {
    const words = name.trim().split(/\s+/u);
    return words.length < 2 ? [] : [new RegExp(`(?<![\\p{L}\\p{N}])${words.map(value => escaped({ value })).join('\\s+')}(?![\\p{L}\\p{N}])`, 'giu')];
}
/** The same digits with any usual spacing; a North American number also without its leading 1. */
function phonePatterns({ phone }: { phone: string }): RegExp[] {
    const digits = phone.replace(/\D/g, '');
    if (digits.length < 7) return [];
    const forms = digits.length === 11 && digits.startsWith('1') ? [digits, digits.slice(1)] : [digits];
    return forms.map(form => new RegExp(`(?<![\\p{L}\\p{N}])(?:\\+|\\()?${form.split('').join('[\\s().-]{0,2}')}(?![\\p{L}\\p{N}])`, 'gu'));
}

/** Bounded at an address's longest length, so a long unbroken text such as an encoded image is still read quickly. */
const emailLike = /[^\s@<>()",;:]{1,254}@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
const phoneLike = /(?<![\p{L}\p{N}])(?:\+|\()?\d(?:[\s().-]{0,2}\d){6,14}(?![\p{L}\p{N}])/gu;

function scrubRetired({ text, retired }: { text: string; retired: NonNullable<PersonDetails['retired']> }): string {
    const phone = ({ found }: { found: string }) => {
        const digits = found.replace(/\D/g, '');
        const forms = digits.length === 10 ? [`+${digits}`, `+1${digits}`] : [`+${digits}`];
        return forms.some(value => retired({ kind: 'phone', value })) ? erasedMark : found;
    };
    // Quotes, brackets and markdown marks around an address are not part of it: `a@b.test`, **a@b.test**, to=a@b.test.
    const email = ({ found }: { found: string }) => {
        if (retired({ kind: 'email', value: found })) return erasedMark;
        const bare = found.match(/[\p{L}\p{N}][\p{L}\p{N}._%+-]*@.+$/u)?.[0];
        return bare && bare !== found && retired({ kind: 'email', value: bare }) ? found.slice(0, -bare.length) + erasedMark : found;
    };
    return text.replace(emailLike, found => email({ found })).replace(phoneLike, found => phone({ found }));
}

/** @example createPersonMatcher({ emails: ['a@b.test'], phones: [], names: ['Ada King'] }).scrub({ text: 'Call Ada King' }) */
export function createPersonMatcher(details: PersonDetails) {
    // Emails first, so a name inside an address never leaves half of it behind.
    const patterns = [...details.emails.map(email => emailPattern({ email })),
        ...details.phones.flatMap(phone => phonePatterns({ phone })), ...details.names.flatMap(name => namePatterns({ name }))];
    const { retired } = details;
    function scrub({ text }: { text: string }): string {
        const known = patterns.reduce((result, pattern) => result.replace(pattern, erasedMark), text);
        return retired ? scrubRetired({ text: known, retired }) : known;
    }
    function scrubValue<T>({ value }: { value: T }): T {
        if (typeof value === 'string') return scrub({ text: value }) as T;
        if (Array.isArray(value)) return value.map(item => scrubValue<unknown>({ value: item })) as T;
        if (value === null || typeof value !== 'object') return value;
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, scrubValue<unknown>({ value: item })])) as T;
    }
    const mentions = ({ value }: { value: unknown }) => JSON.stringify(scrubValue({ value })) !== JSON.stringify(value);
    return { empty: patterns.length === 0 && !retired, scrub, scrubValue, mentions };
}
