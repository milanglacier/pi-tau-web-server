CREATE TABLE waitlist (
  id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  class_id  uuid NOT NULL REFERENCES classes (id),
  member_id uuid NOT NULL REFERENCES members (id),
  is_member boolean NOT NULL DEFAULT false,
  joined_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (class_id, member_id)
);
