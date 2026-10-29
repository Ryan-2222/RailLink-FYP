-- Contact details, the Stripe payment and refund, and the once-only email
-- claims. One row per booking_ref. Safe to run more than once.
--
--   docker exec -i fyp-mysql mysql -urailway -prailway railway < database/04_booking_flow.sql

USE railway;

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
