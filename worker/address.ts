// An inbox's short address: the id in `https://<host>/inbox/<short>`, easier to read in a website form.
//
// - 12 characters from a 32-letter alphabet with no look-alikes (no i, l, o or u): 60 random bits. Not guessable in any
//   useful number of tries, and the ingest path's flood limits and its cache of missing addresses (inboxes.ts) see to the rest.
// - Lower case only, so it reads the same however a person or a tool types it back.
// - It is an extra address, not a replacement: the full address, `/v1/in/<uuid>` (the `slug`), works exactly the same, and the
//   dashboard shows both.

export const SHORT_ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
export const SHORT_LENGTH = 12;
export const SHORT_ADDRESS = /^[0-9abcdefghjkmnpqrstvwxyz]{12}$/;

/** A fresh random short address. 32 letters is 5 bits a character, so every byte maps to one letter with no bias. */
export function newShortAddress(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(SHORT_LENGTH));
  let out = "";
  for (const b of bytes) out += SHORT_ALPHABET[b & 31];
  return out;
}

export const isShortAddress = (s: string): boolean => SHORT_ADDRESS.test(s);
