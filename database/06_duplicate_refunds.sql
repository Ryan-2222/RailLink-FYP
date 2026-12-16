USE railway;

CREATE TABLE IF NOT EXISTS duplicate_refunds (
    payment_intent_id VARCHAR(255) NOT NULL PRIMARY KEY,
    booking_id INT NOT NULL,
    refund_id VARCHAR(255) NOT NULL,
    FOREIGN KEY (booking_id) REFERENCES bookings (id) ON DELETE CASCADE
);
