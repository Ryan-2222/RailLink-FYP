-- Adds seat classes, idempotency records, and the per-user data the web
-- client used to keep only in the browser. Safe to run more than once.
--
--   docker exec -i fyp-mysql mysql -urailway -prailway railway < database/03_user_data.sql

USE railway;

SET NAMES utf8mb4;

-- trains.business_rows: the first N rows are business class (2+1, seats A C F).
SET @exists := (
    SELECT COUNT(*) FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'trains' AND column_name = 'business_rows'
);
SET @sql := IF(@exists = 0,
    'ALTER TABLE trains ADD COLUMN business_rows INT NOT NULL DEFAULT 0',
    'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

CREATE TABLE IF NOT EXISTS idempotency_records (
    id INT NOT NULL AUTO_INCREMENT,
    user_id INT NOT NULL,
    `key` VARCHAR(64) NOT NULL,
    method VARCHAR(8) NOT NULL,
    path VARCHAR(255) NOT NULL,
    request_hash VARCHAR(64) NOT NULL,
    status_code INT NOT NULL,
    response_body TEXT NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY ix_idempotency_user_id (user_id),
    UNIQUE KEY uq_idempotency_user_key (user_id, `key`),
    CONSTRAINT fk_idempotency_user FOREIGN KEY (user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS saved_passengers (
    id INT NOT NULL AUTO_INCREMENT,
    user_id INT NOT NULL,
    name VARCHAR(128) NOT NULL,
    PRIMARY KEY (id),
    KEY ix_saved_passengers_user_id (user_id),
    UNIQUE KEY uq_saved_passenger (user_id, name),
    CONSTRAINT fk_saved_passengers_user FOREIGN KEY (user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS favourites (
    id INT NOT NULL AUTO_INCREMENT,
    user_id INT NOT NULL,
    train_code VARCHAR(32) NOT NULL,
    origin VARCHAR(16) NOT NULL,
    destination VARCHAR(16) NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY ix_favourites_user_id (user_id),
    UNIQUE KEY uq_favourite (user_id, train_code, origin, destination),
    CONSTRAINT fk_favourites_user FOREIGN KEY (user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS search_history (
    id INT NOT NULL AUTO_INCREMENT,
    user_id INT NOT NULL,
    origin VARCHAR(16) NOT NULL,
    destination VARCHAR(16) NOT NULL,
    travel_date DATE NOT NULL,
    searched_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY ix_search_history_user_id (user_id),
    CONSTRAINT fk_search_history_user FOREIGN KEY (user_id) REFERENCES users (id)
);

CREATE TABLE IF NOT EXISTS user_preferences (
    user_id INT NOT NULL,
    origin VARCHAR(16) NOT NULL,
    destination VARCHAR(16) NOT NULL,
    PRIMARY KEY (user_id),
    CONSTRAINT fk_user_preferences_user FOREIGN KEY (user_id) REFERENCES users (id)
);
