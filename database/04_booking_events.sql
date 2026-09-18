-- Append-only booking audit log. Safe to run more than once.
-- A new database already gets this table from 01_schema.sql.
--
--   docker exec -i fyp-mysql mysql -urailway -prailway railway < database/04_booking_events.sql

USE railway;

SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS booking_events (
    id INT NOT NULL AUTO_INCREMENT,
    booking_ref VARCHAR(32) NOT NULL,
    event VARCHAR(32) NOT NULL,
    actor_user_id INT NULL,
    detail VARCHAR(255) NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY ix_booking_events_booking_ref (booking_ref),
    KEY ix_booking_events_actor_user_id (actor_user_id),
    KEY ix_booking_events_created_at (created_at),
    CONSTRAINT fk_booking_events_actor FOREIGN KEY (actor_user_id) REFERENCES users (id)
);
