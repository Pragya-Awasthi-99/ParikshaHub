-- Strictly isolated PostgreSQL databases and credentials per service.
-- No service role has CONNECT or table permissions on another service's database.

CREATE USER app_user WITH PASSWORD 'app_pass_dev';
CREATE DATABASE app_db OWNER app_user;
REVOKE ALL ON DATABASE app_db FROM PUBLIC;

CREATE USER exam_user WITH PASSWORD 'exam_pass_dev';
CREATE DATABASE exam_db OWNER exam_user;
REVOKE ALL ON DATABASE exam_db FROM PUBLIC;

CREATE USER eval_user WITH PASSWORD 'eval_pass_dev';
CREATE DATABASE eval_db OWNER eval_user;
REVOKE ALL ON DATABASE eval_db FROM PUBLIC;

CREATE USER result_user WITH PASSWORD 'result_pass_dev';
CREATE DATABASE result_db OWNER result_user;
REVOKE ALL ON DATABASE result_db FROM PUBLIC;

CREATE USER notify_user WITH PASSWORD 'notify_pass_dev';
CREATE DATABASE notify_db OWNER notify_user;
REVOKE ALL ON DATABASE notify_db FROM PUBLIC;

\connect app_db
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT ALL ON SCHEMA public TO app_user;

\connect exam_db
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT ALL ON SCHEMA public TO exam_user;

\connect eval_db
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT ALL ON SCHEMA public TO eval_user;

\connect result_db
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT ALL ON SCHEMA public TO result_user;

\connect notify_db
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT ALL ON SCHEMA public TO notify_user;
