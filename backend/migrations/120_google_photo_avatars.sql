-- Google profile photos are no longer used as avatars.
UPDATE users
   SET profile_image_url = NULL
 WHERE profile_image_url ~* '^https?://([a-z0-9-]+\.)*googleusercontent\.com([/:?#]|$)';
