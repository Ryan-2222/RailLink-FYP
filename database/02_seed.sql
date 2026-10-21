-- Demo rows. Same data as backend/backup/seed.py
-- Passwords (bcrypt): admin123 / user12345
-- Schedules: today + next 6 days, one run per train per day.
--
-- Stopping patterns (fare_from_origin is cumulative from the first stop):
--   G6531  XiJiuLong - Futian - ShenZhenbei - Humen - GuangZhouNan
--   G6532  GuangZhouNan - Humen - ShenZhenbei - Futian - XiJiuLong
--   G6581  XiJiuLong - ShenZhenbei  (short run, skips Futian)
--   G6551  XiJiuLong - Humen  (direct, no middle stations)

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

INSERT INTO stations (code, name) VALUES
    ('HKW', 'XiJiuLong'),
    ('FTN', 'Futian'),
    ('SZN', 'ShenZhenbei'),
    ('HMN', 'Humen'),
    ('GZS', 'GuangZhouNan')
AS new
ON DUPLICATE KEY UPDATE name = new.name;

-- INSERT will not change a name that is already stored on older MySQL, so set them again.
UPDATE stations SET name = 'XiJiuLong' WHERE code = 'HKW';
UPDATE stations SET name = 'Futian' WHERE code = 'FTN';
UPDATE stations SET name = 'ShenZhenbei' WHERE code = 'SZN';
UPDATE stations SET name = 'Humen' WHERE code = 'HMN';
UPDATE stations SET name = 'GuangZhouNan' WHERE code = 'GZS';

INSERT IGNORE INTO trains (code, capacity) VALUES
    ('G6531', 16),
    ('G6532', 16),
    ('G6581', 20),
    ('G6551', 16);

INSERT INTO schedules (train_id, service_date)
SELECT t.id, DATE_ADD(CURDATE(), INTERVAL d.n DAY)
FROM (
    SELECT 0 AS n UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3
    UNION ALL SELECT 4 UNION ALL SELECT 5 UNION ALL SELECT 6
) AS d
JOIN trains t ON t.code IN ('G6531', 'G6532', 'G6581', 'G6551')
WHERE NOT EXISTS (
    SELECT 1
    FROM schedules s
    WHERE s.train_id = t.id
      AND s.service_date = DATE_ADD(CURDATE(), INTERVAL d.n DAY)
);

-- arrive_min / depart_min are minutes after midnight on the service date.
INSERT INTO schedule_stops (schedule_id, station_id, seq, arrive_at, depart_at, fare_from_origin)
SELECT s.id,
       st.id,
       p.seq,
       CASE
           WHEN p.arrive_min IS NULL THEN NULL
           ELSE TIMESTAMPADD(MINUTE, p.arrive_min, TIMESTAMP(s.service_date))
       END,
       CASE
           WHEN p.depart_min IS NULL THEN NULL
           ELSE TIMESTAMPADD(MINUTE, p.depart_min, TIMESTAMP(s.service_date))
       END,
       p.fare
FROM schedules s
JOIN trains tr ON tr.id = s.train_id
JOIN (
    SELECT 'G6531' AS train_code, 'HKW' AS station_code, 0 AS seq,
           CAST(NULL AS SIGNED) AS arrive_min, 495 AS depart_min, 0.00 AS fare
    UNION ALL SELECT 'G6531', 'FTN', 1, 509, 511, 68.00
    UNION ALL SELECT 'G6531', 'SZN', 2, 518, 520, 75.00
    UNION ALL SELECT 'G6531', 'HMN', 3, 538, 540, 207.00
    UNION ALL SELECT 'G6531', 'GZS', 4, 562, NULL, 247.00
    UNION ALL SELECT 'G6532', 'GZS', 0, NULL, 605, 0.00
    UNION ALL SELECT 'G6532', 'HMN', 1, 624, 626, 40.00
    UNION ALL SELECT 'G6532', 'SZN', 2, 645, 647, 172.00
    UNION ALL SELECT 'G6532', 'FTN', 3, 654, 656, 179.00
    UNION ALL SELECT 'G6532', 'HKW', 4, 670, NULL, 247.00
    UNION ALL SELECT 'G6581', 'HKW', 0, NULL, 540, 0.00
    UNION ALL SELECT 'G6581', 'SZN', 1, 558, NULL, 75.00
    UNION ALL SELECT 'G6551', 'HKW', 0, NULL, 750, 0.00
    UNION ALL SELECT 'G6551', 'HMN', 1, 790, NULL, 207.00
) AS p ON p.train_code = tr.code
JOIN stations st ON st.code = p.station_code
WHERE NOT EXISTS (
    SELECT 1
    FROM schedule_stops existing
    WHERE existing.schedule_id = s.id
      AND existing.seq = p.seq
);

-- INSERT IGNORE will not rename a station that was stored with an English label.
UPDATE stations SET name = 'XiJiuLong' WHERE code = 'HKW';
UPDATE stations SET name = 'ShenZhenbei' WHERE code = 'SZN';
UPDATE stations SET name = 'GuangZhouNan' WHERE code = 'GZS';
