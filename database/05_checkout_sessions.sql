-- Checkout session ids for a booking, so a paid Stripe session can be
-- reconciled when STRIPE_WEBHOOK_SECRET is unset. Safe to run more than once.
-- The API also adds this column on startup.
--
--   docker exec -i fyp-mysql mysql -urailway -prailway railway < database/05_checkout_sessions.sql

USE railway;

SET @exists := (
    SELECT COUNT(*)
    FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE()
      AND TABLE_NAME = 'bookings'
      AND COLUMN_NAME = 'checkout_session_ids'
);
SET @sql := IF(
    @exists = 0,
    'ALTER TABLE bookings ADD COLUMN checkout_session_ids TEXT NULL',
    'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
