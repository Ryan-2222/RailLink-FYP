-- Demo rows. Same accounts/trains as backend/app/seed.py
-- Passwords (bcrypt): admin123 / user12345
-- Schedules: today + next 6 days.

USE railway;

SET NAMES utf8mb4;

INSERT IGNORE INTO users (email, password_hash, is_admin) VALUES
(
    'admin@example.com',
    '$2b$12$95GFnCnPbqNQVPAhc8ldM.YkMFhCbpSufUGUOUfJYZcOkmzSj3tCu',
    1
),
(
    'user@example.com',
    '$2b$12$6ApgtMpXbH5dofSZMBowLOOqE1ty52lhGM7WA0aYcGtA1xN6cJ4nq',
    0
);

INSERT IGNORE INTO trains (code, capacity) VALUES
    ('G6531', 16),
    ('G6532', 16),
    ('G6581', 20);

INSERT IGNORE INTO routes (origin, destination) VALUES
    ('Hong Kong West Kowloon', 'Guangzhou South'),
    ('Guangzhou South', 'Hong Kong West Kowloon'),
    ('Hong Kong West Kowloon', 'Shenzhen North'),
    ('Shenzhen North', 'Hong Kong West Kowloon');

INSERT INTO schedules (train_id, route_id, depart_at, arrive_at, price)
SELECT t.id, r.id,
       TIMESTAMP(DATE_ADD(CURDATE(), INTERVAL d.n DAY), tmap.depart_t),
       TIMESTAMP(DATE_ADD(CURDATE(), INTERVAL d.n DAY), tmap.arrive_t),
       tmap.price
FROM (
    SELECT 0 AS n UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3
    UNION ALL SELECT 4 UNION ALL SELECT 5 UNION ALL SELECT 6
) AS d
CROSS JOIN (
    SELECT 'G6531' AS code, 'Hong Kong West Kowloon' AS origin, 'Guangzhou South' AS destination,
           '08:15:00' AS depart_t, '09:10:00' AS arrive_t, 342.00 AS price
    UNION ALL
    SELECT 'G6532', 'Guangzhou South', 'Hong Kong West Kowloon',
           '10:05:00', '11:00:00', 342.00
    UNION ALL
    SELECT 'G6581', 'Hong Kong West Kowloon', 'Shenzhen North',
           '09:00:00', '09:18:00', 80.00
    UNION ALL
    SELECT 'G6581', 'Shenzhen North', 'Hong Kong West Kowloon',
           '18:30:00', '18:48:00', 80.00
) AS tmap
JOIN trains t ON t.code = tmap.code
JOIN routes r ON r.origin = tmap.origin AND r.destination = tmap.destination
WHERE NOT EXISTS (
    SELECT 1
    FROM schedules s
    WHERE s.train_id = t.id
      AND s.route_id = r.id
      AND s.depart_at = TIMESTAMP(DATE_ADD(CURDATE(), INTERVAL d.n DAY), tmap.depart_t)
);
