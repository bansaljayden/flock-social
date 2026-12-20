-- Drawn avatars come from Flock instead of DiceBear's hosted API.
UPDATE users
   SET profile_image_url = regexp_replace(
         profile_image_url,
         '^https://api\.dicebear\.com/7\.x/(adventurer|avataaars|bottts|personas|pixel-art)/svg\?seed=([A-Za-z0-9]{1,64})$',
         'https://api.flockcorp.com/api/avatars/\1/svg?seed=\2'
       )
 WHERE profile_image_url ~ '^https://api\.dicebear\.com/7\.x/(adventurer|avataaars|bottts|personas|pixel-art)/svg\?seed=[A-Za-z0-9]{1,64}$';
