-- Phase 1 schema. Matches backend/app/models.py
-- Docker: mounted into /docker-entrypoint-initdb.d (runs only on first empty volume).
-- Manual: docker exec -i fyp-mysql mysql -urailway -prailway railway < database/01_schema.sql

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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS trains (
    id INT NOT NULL AUTO_INCREMENT,
    code VARCHAR(32) NOT NULL,
    capacity INT NOT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY ix_trains_code (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS routes (
    id INT NOT NULL AUTO_INCREMENT,
    origin VARCHAR(64) NOT NULL,
    destination VARCHAR(64) NOT NULL,
    PRIMARY KEY (id),
    KEY ix_routes_origin (origin),
    KEY ix_routes_destination (destination),
    UNIQUE KEY uq_route_od (origin, destination)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS schedules (
    id INT NOT NULL AUTO_INCREMENT,
    train_id INT NOT NULL,
    route_id INT NOT NULL,
    depart_at DATETIME NOT NULL,
    arrive_at DATETIME NOT NULL,
    price DECIMAL(10, 2) NOT NULL,
    PRIMARY KEY (id),
    KEY ix_schedules_train_id (train_id),
    KEY ix_schedules_route_id (route_id),
    KEY ix_schedules_depart_at (depart_at),
    CONSTRAINT fk_schedules_train FOREIGN KEY (train_id) REFERENCES trains (id),
    CONSTRAINT fk_schedules_route FOREIGN KEY (route_id) REFERENCES routes (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS tickets (
    id INT NOT NULL AUTO_INCREMENT,
    user_id INT NOT NULL,
    schedule_id INT NOT NULL,
    seat_no VARCHAR(8) NOT NULL,
    passenger_name VARCHAR(128) NOT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'reserved',
    booking_ref VARCHAR(32) NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY ix_tickets_user_id (user_id),
    KEY ix_tickets_schedule_id (schedule_id),
    KEY ix_tickets_status (status),
    KEY ix_tickets_booking_ref (booking_ref),
    CONSTRAINT fk_tickets_user FOREIGN KEY (user_id) REFERENCES users (id),
    CONSTRAINT fk_tickets_schedule FOREIGN KEY (schedule_id) REFERENCES schedules (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
