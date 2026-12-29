-- Older recovery commands wrote millisecond timestamps. Better Auth compares ISO strings in SQLite.
UPDATE verification
SET expiresAt = strftime('%Y-%m-%dT%H:%M:%fZ', expiresAt / 1000.0, 'unixepoch'),
    createdAt = strftime('%Y-%m-%dT%H:%M:%fZ', createdAt / 1000.0, 'unixepoch'),
    updatedAt = strftime('%Y-%m-%dT%H:%M:%fZ', updatedAt / 1000.0, 'unixepoch')
WHERE identifier LIKE 'reset-password:%'
  AND typeof(expiresAt) = 'integer'
  AND typeof(createdAt) = 'integer'
  AND typeof(updatedAt) = 'integer';
