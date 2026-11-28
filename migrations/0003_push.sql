-- Suscripciones a recordatorios (una por dispositivo). Sin fila = recordatorios apagados.
-- `sent_day` y `sent_keys` (separadas por coma) evitan mandar dos veces lo mismo en un día.
create table "push_subscription" ("endpoint" text not null primary key, "user_id" text not null references "user" ("id") on delete cascade, "p256dh" text not null, "auth" text not null, "time_zone" text not null, "mode" text not null, "day_end" text not null, "sent_day" text, "sent_keys" text not null default '', "created_at" integer not null);

create index "push_subscription_user_id_idx" on "push_subscription" ("user_id");
