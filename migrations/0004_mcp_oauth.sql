-- Conector MCP (Claude): OAuth propio sobre el login de Google. De los secretos solo se guarda el hash.
create table "oauth_client" ("client_id" text not null primary key, "redirect_uris" text not null, "client_name" text not null default '', "secret_hash" text not null default '', "created_at" integer not null);

create table "oauth_code" ("code_hash" text not null primary key, "client_id" text not null references "oauth_client" ("client_id") on delete cascade, "user_id" text not null references "user" ("id") on delete cascade, "redirect_uri" text not null, "code_challenge" text not null, "expires_at" integer not null);

-- Una fila por conexión: el token de acceso y el de renovación rotan juntos.
create table "mcp_connection" ("id" text not null primary key, "user_id" text not null references "user" ("id") on delete cascade, "client_id" text not null references "oauth_client" ("client_id") on delete cascade, "access_hash" text not null unique, "refresh_hash" text not null unique, "created_at" integer not null, "last_used_at" integer);

create index "mcp_connection_user_id_idx" on "mcp_connection" ("user_id");
