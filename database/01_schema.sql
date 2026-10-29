-- Schema. Matches backend/app/models.py
-- Docker: mounted into /docker-entrypoint-initdb.d (runs only on first empty volume).
-- Manual: docker exec -i fyp-mysql mysql -urailway -prailway railway < database/01_schema.sql
--
-- A train run (schedules) calls at a list of stations (schedule_stops) in `seq`
-- order. A ticket stores the boarding and alighting stop, so fares and seat
-- availability are per segment: the same seat can be sold again on a part of
-- the run nobody is riding. That rule lives in the application, not in a unique
-- constraint, because it compares ranges rather than equal values.

USE railway;

SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS users (
    id INT NOT NULL AUTO_INCREMENT,
    email VARCHAR(255) NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    is_admin TINYINT(1) NOT NULL DEFAULT 0,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY ix_users_email (email)
);

CREATE TABLE IF NOT EXISTS stations (
    id INT NOT NULL AUTO_INCREMENT,
    code VARCHAR(16) NOT NULL,
    name VARCHAR(64) NOT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY ix_stations_code (code),
    UNIQUE KEY ix_stations_name (name)
);

CREATE TABLE IF NOT EXISTS trains (
    id INT NOT NULL AUTO_INCREMENT,
    code VARCHAR(32) NOT NULL,
    capacity INT NOT NULL,
    -- The first N rows are business class (2+1). The rest are standard.
    business_rows INT NOT NULL DEFAULT 0,
    PRIMARY KEY (id),
    UNIQUE KEY ix_trains_code (code)
);

CREATE TABLE IF NOT EXISTS schedules (
    id INT NOT NULL AUTO_INCREMENT,
    train_id INT NOT NULL,
    service_date DATE NOT NULL,
    PRIMARY KEY (id),
    KEY ix_schedules_train_id (train_id),
    KEY ix_schedules_service_date (service_date),
    UNIQUE KEY uq_schedule_train_day (train_id, service_date),
    CONSTRAINT fk_schedules_train FOREIGN KEY (train_id) REFERENCES trains (id)
);

CREATE TABLE IF NOT EXISTS schedule_stops (
    id INT NOT NULL AUTO_INCREMENT,
    schedule_id INT NOT NULL,
    station_id INT NOT NULL,
    seq INT NOT NULL,
    arrive_at DATETIME NULL,
    depart_at DATETIME NULL,
    fare_from_origin DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
    PRIMARY KEY (id),
    KEY ix_schedule_stops_schedule_id (schedule_id),
    KEY ix_schedule_stops_station_id (station_id),
    UNIQUE KEY uq_stop_schedule_seq (schedule_id, seq),
    UNIQUE KEY uq_stop_schedule_station (schedule_id, station_id),
    CONSTRAINT fk_stops_schedule FOREIGN KEY (schedule_id) REFERENCES schedules (id),
    CONSTRAINT fk_stops_station FOREIGN KEY (station_id) REFERENCES stations (id)
);

CREATE TABLE IF NOT EXISTS tickets (
    id INT NOT NULL AUTO_INCREMENT,
    user_id INT NOT NULL,
    schedule_id INT NOT NULL,
    board_stop_id INT NOT NULL,
    alight_stop_id INT NOT NULL,
    seat_no VARCHAR(8) NOT NULL,
    passenger_name VARCHAR(128) NOT NULL,
    fare DECIMAL(10, 2) NOT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'reserved',
    booking_ref VARCHAR(32) NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY ix_tickets_user_id (user_id),
    KEY ix_tickets_schedule_id (schedule_id),
    KEY ix_tickets_board_stop_id (board_stop_id),
    KEY ix_tickets_alight_stop_id (alight_stop_id),
    KEY ix_tickets_status (status),
    KEY ix_tickets_booking_ref (booking_ref),
    CONSTRAINT fk_tickets_user FOREIGN KEY (user_id) REFERENCES users (id),
    CONSTRAINT fk_tickets_schedule FOREIGN KEY (schedule_id) REFERENCES schedules (id),
    CONSTRAINT fk_tickets_board_stop FOREIGN KEY (board_stop_id) REFERENCES schedule_stops (id),
    CONSTRAINT fk_tickets_alight_stop FOREIGN KEY (alight_stop_id) REFERENCES schedule_stops (id)
);

CREATE TABLE IF NOT EXISTS bookings (
    id INT NOT NULL AUTO_INCREMENT,
    booking_ref VARCHAR(32) NOT NULL,
    user_id INT NOT NULL,
    contact_email VARCHAR(255) NULL,
    contact_phone VARCHAR(32) NULL,
    payment_intent_id VARCHAR(255) NULL,
    checkout_session_ids TEXT NULL,
    refund_id VARCHAR(255) NULL,
    refund_amount DECIMAL(10, 2) NULL,
    reserved_email_sent_at DATETIME NULL,
    paid_email_sent_at DATETIME NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_bookings_ref (booking_ref),
    KEY ix_bookings_user_id (user_id),
    CONSTRAINT fk_bookings_user FOREIGN KEY (user_id) REFERENCES users (id)
);

-- One row per thing that happened to a booking. The API inserts these and
-- does not update them. event is held, paid, cancelled, hold_expired, or
-- checked_in. actor_user_id is null when the hold sweeper releases the seats.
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
