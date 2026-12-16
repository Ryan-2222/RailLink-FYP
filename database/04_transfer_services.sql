-- Connecting trains for one-change journeys. Safe to run more than once.
-- Fresh databases also get these rows from 02_seed.sql.
-- The API refresh (backend/app/demo_window.py) inserts these trains for
-- today and the next 6 days as well, without deleting bookings.
--
--   docker exec -i fyp-mysql mysql -urailway -prailway railway < database/04_transfer_services.sql

USE railway;

SET NAMES utf8mb4;

INSERT IGNORE INTO trains (code, capacity) VALUES
    ('G8101', 16),
    ('G8103', 16),
    ('G8111', 16),
    ('G8113', 16),
    ('G8202', 16),
    ('G8204', 16);

INSERT INTO schedules (train_id, service_date)
SELECT t.id, DATE_ADD(DATE(UTC_TIMESTAMP() + INTERVAL 8 HOUR), INTERVAL d.n DAY)
FROM (
    SELECT 0 AS n UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3
    UNION ALL SELECT 4 UNION ALL SELECT 5 UNION ALL SELECT 6
) AS d
JOIN trains t ON t.code IN ('G8101', 'G8103', 'G8111', 'G8113', 'G8202', 'G8204')
WHERE NOT EXISTS (
    SELECT 1
    FROM schedules s
    WHERE s.train_id = t.id
      AND s.service_date = DATE_ADD(DATE(UTC_TIMESTAMP() + INTERVAL 8 HOUR), INTERVAL d.n DAY)
);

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
    SELECT 'G8101' AS train_code, 'HKW' AS station_code, 0 AS seq,
           CAST(NULL AS SIGNED) AS arrive_min, 450 AS depart_min, 0.00 AS fare
    UNION ALL SELECT 'G8101', 'FTN', 1, 464, 466, 68.00
    UNION ALL SELECT 'G8101', 'SZN', 2, 473, NULL, 75.00
    UNION ALL SELECT 'G8103', 'SZN', 0, NULL, 495, 0.00
    UNION ALL SELECT 'G8103', 'HMN', 1, 515, 517, 132.00
    UNION ALL SELECT 'G8103', 'GZS', 2, 540, NULL, 172.00
    UNION ALL SELECT 'G8111', 'HKW', 0, NULL, 1085, 0.00
    UNION ALL SELECT 'G8111', 'FTN', 1, 1099, 1101, 68.00
    UNION ALL SELECT 'G8111', 'SZN', 2, 1108, NULL, 75.00
    UNION ALL SELECT 'G8113', 'SZN', 0, NULL, 1130, 0.00
    UNION ALL SELECT 'G8113', 'HMN', 1, 1150, 1152, 132.00
    UNION ALL SELECT 'G8113', 'GZS', 2, 1175, NULL, 172.00
    UNION ALL SELECT 'G8202', 'GZS', 0, NULL, 690, 0.00
    UNION ALL SELECT 'G8202', 'SZN', 1, 735, NULL, 172.00
    UNION ALL SELECT 'G8204', 'SZN', 0, NULL, 755, 0.00
    UNION ALL SELECT 'G8204', 'FTN', 1, 762, 764, 7.00
    UNION ALL SELECT 'G8204', 'HKW', 2, 778, NULL, 75.00
) AS p ON p.train_code = tr.code
JOIN stations st ON st.code = p.station_code
WHERE NOT EXISTS (
    SELECT 1
    FROM schedule_stops existing
    WHERE existing.schedule_id = s.id
      AND existing.seq = p.seq
);
