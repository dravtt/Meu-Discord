-- Personal data can be stored encrypted (see src/pii.ts). email_hash finds an account by e-mail; birthdate_enc holds the encrypted birth date.
ALTER TABLE users ADD COLUMN email_hash text;
ALTER TABLE users ADD COLUMN birthdate_enc text;
