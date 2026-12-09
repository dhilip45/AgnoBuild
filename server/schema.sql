CREATE DATABASE IF NOT EXISTS dockerbuild CHARACTER SET utf8mb4;
USE dockerbuild;

CREATE TABLE IF NOT EXISTS settings (
  k VARCHAR(64) PRIMARY KEY,
  v VARCHAR(512) NOT NULL
);

CREATE TABLE IF NOT EXISTS credentials (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  type ENUM('Docker Hub','GitHub Container Registry','AWS Elastic Container Registry','Custom Private Registry') NOT NULL,
  url VARCHAR(255) NOT NULL,
  username VARCHAR(255) NOT NULL,
  secret_enc TEXT NOT NULL,            -- AES-256-GCM, never returned by the API
  is_default TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS builds (
  id INT AUTO_INCREMENT PRIMARY KEY,
  repo VARCHAR(255) NOT NULL,
  url VARCHAR(255) NOT NULL,
  branch VARCHAR(120) NOT NULL,
  folder ENUM('Client','Server','Root','Custom') NOT NULL,
  dockerfile VARCHAR(255) NOT NULL,
  context_dir VARCHAR(255) NOT NULL,
  image VARCHAR(200) NOT NULL,
  tag VARCHAR(128) NOT NULL,
  status ENUM('Queued','Running','Success','Failed') NOT NULL DEFAULT 'Queued',
  duration_s INT NULL,
  log MEDIUMTEXT NULL,
  files_json JSON NULL,                -- generated previews only, no secret values
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX (status), INDEX (repo), INDEX (created_at)
);

CREATE TABLE IF NOT EXISTS pushes (
  id INT AUTO_INCREMENT PRIMARY KEY,
  image_ref VARCHAR(400) NOT NULL,
  credential_id INT NULL,
  status ENUM('Running','Success','Failed') NOT NULL DEFAULT 'Running',
  log MEDIUMTEXT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- CD: saved server connections. Secrets are AES-256-GCM encrypted and never returned by the API.
CREATE TABLE IF NOT EXISTS connections (
  id INT AUTO_INCREMENT PRIMARY KEY,
  kind ENUM('ssh','kubernetes') NOT NULL DEFAULT 'ssh',
  name VARCHAR(120) NOT NULL,
  host VARCHAR(255) NOT NULL,
  port INT NOT NULL DEFAULT 22,
  username VARCHAR(64) NOT NULL,
  auth_type ENUM('key','password','kubeconfig') NOT NULL,
  context_name VARCHAR(255) NULL,      -- kubernetes: the kubeconfig context in use
  server_url VARCHAR(500) NULL,        -- kubernetes: API server URL
  secret_enc TEXT NOT NULL,            -- private key PEM or password/token
  passphrase_enc TEXT NULL,
  key_filename VARCHAR(255) NULL,
  status ENUM('Not Tested','Connected','Disconnected','Authentication Failed') NOT NULL DEFAULT 'Not Tested',
  status_detail VARCHAR(255) NULL,
  last_tested TIMESTAMP NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_conn_name (name)
);

-- Trusted SSH host keys (trust on first use, confirmed by the user; changed keys are never auto-trusted)
CREATE TABLE IF NOT EXISTS known_hosts (
  host VARCHAR(255) NOT NULL,
  port INT NOT NULL,
  key_type VARCHAR(40) NOT NULL,
  fingerprint VARCHAR(100) NOT NULL,   -- SHA256:base64
  trusted_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (host, port)
);

-- CD: deployments (future-ready; no code writes to these yet)
CREATE TABLE IF NOT EXISTS deployments (
  id INT AUTO_INCREMENT PRIMARY KEY,
  connection_id INT NULL,
  image_ref VARCHAR(400) NOT NULL,
  status ENUM('Queued','Running','Success','Failed') NOT NULL DEFAULT 'Queued',
  namespace VARCHAR(63) NULL,
  container_name VARCHAR(63) NULL,
  manifest_path VARCHAR(500) NULL,
  log MEDIUMTEXT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  finished_at TIMESTAMP NULL,
  INDEX (status), INDEX (created_at)
);

-- CI: saved pipeline configurations
CREATE TABLE IF NOT EXISTS ci_pipelines (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  registry_mode ENUM('none','public','private') NOT NULL DEFAULT 'none',
  credential_id INT NULL,
  description TEXT NULL,
  build_type ENUM('Frontend','Backend','Full Stack') NOT NULL DEFAULT 'Full Stack',
  repo VARCHAR(255) NOT NULL,
  url VARCHAR(255) NOT NULL,
  branch VARCHAR(120) NOT NULL,
  auth_type ENUM('none','ssh','token') NOT NULL DEFAULT 'none',
  token_enc TEXT NULL,
  folder ENUM('Client','Server','Root','Custom') NOT NULL DEFAULT 'Root',
  dockerfile VARCHAR(255) NOT NULL,
  context_dir VARCHAR(255) NOT NULL DEFAULT '.',
  image VARCHAR(200) NOT NULL,
  tag VARCHAR(128) NOT NULL DEFAULT 'latest',
  build_args_json JSON NULL,
  env_keys_json JSON NULL,
  pre_commands_json JSON NULL,
  tests_enabled TINYINT(1) NOT NULL DEFAULT 0,
  test_command VARCHAR(500) NULL,
  test_timeout_s INT NULL,
  test_config TEXT NULL,
  status ENUM('Draft','Ready','Running','Success','Failed','Cancelled') NOT NULL DEFAULT 'Ready',
  last_execution_id INT NULL,
  last_executed_at TIMESTAMP NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX (status), INDEX (created_at)
);

-- CI: pipeline execution history (preserved even if pipeline config is deleted)
CREATE TABLE IF NOT EXISTS ci_pipeline_executions (
  id INT AUTO_INCREMENT PRIMARY KEY,
  pipeline_id INT NULL,
  pipeline_name VARCHAR(120) NOT NULL,
  repo VARCHAR(255) NOT NULL,
  url VARCHAR(255) NOT NULL,
  branch VARCHAR(120) NOT NULL,
  build_type ENUM('Frontend','Backend','Full Stack') NOT NULL,
  image VARCHAR(200) NOT NULL,
  tag VARCHAR(128) NOT NULL,
  status ENUM('Running','Success','Failed','Cancelled') NOT NULL DEFAULT 'Running',
  current_stage VARCHAR(64) NULL,
  progress INT NOT NULL DEFAULT 0,
  started_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  finished_at TIMESTAMP NULL,
  duration_s INT NULL,
  error_message TEXT NULL,
  log MEDIUMTEXT NULL,
  INDEX (pipeline_id), INDEX (status), INDEX (started_at)
);

-- CI: per-stage execution results
CREATE TABLE IF NOT EXISTS ci_pipeline_stages (
  id INT AUTO_INCREMENT PRIMARY KEY,
  execution_id INT NOT NULL,
  stage_order INT NOT NULL,
  stage_key VARCHAR(40) NOT NULL,
  stage_name VARCHAR(80) NOT NULL,
  status ENUM('Pending','Running','Success','Failed','Skipped') NOT NULL DEFAULT 'Pending',
  started_at TIMESTAMP NULL,
  finished_at TIMESTAMP NULL,
  duration_ms INT NULL,
  message VARCHAR(500) NULL,
  log MEDIUMTEXT NULL,
  INDEX (execution_id),
  FOREIGN KEY (execution_id) REFERENCES ci_pipeline_executions(id) ON DELETE CASCADE
);

-- CI: optional test execution summaries
CREATE TABLE IF NOT EXISTS ci_pipeline_test_results (
  id INT AUTO_INCREMENT PRIMARY KEY,
  execution_id INT NOT NULL,
  enabled TINYINT(1) NOT NULL DEFAULT 0,
  test_command VARCHAR(500) NULL,
  total_tests INT NULL,
  total_runs INT NULL,
  passed_tests INT NULL,
  failed_tests INT NULL,
  skipped_tests INT NULL,
  duration_ms INT NULL,
  status ENUM('Pending','Running','Passed','Failed','Skipped') NOT NULL DEFAULT 'Skipped',
  failed_details MEDIUMTEXT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_exec_test (execution_id),
  FOREIGN KEY (execution_id) REFERENCES ci_pipeline_executions(id) ON DELETE CASCADE
);
