Vendored third-party decryption helpers (obfuscation, not security).

- `incy-link-encoder.js` — `@incy/link-encoder` v? (MIT, INCY LLC), CJS dist,
  `decryptLink()` for `incy://crypt1/…`. Source: https://github.com/INCY-DEV/incy-link-encoder
  K1 key material ships inside official clients and in the published npm package.
- `happ-decryptor-crypt14.js` — `happ://crypt…`–`crypt4` decryptor extracted from
  `happ-decryptor` (source repo has no license header; keys ship inside official Happ
  clients); node-forge (MIT) bundled; RSA PKCS1v15 private keys for crypt1-4.
  Source: https://github.com/LeeeeT/happ-decryptor
  `happ://crypt5` is NOT included (needs liberror-code emulation data).
