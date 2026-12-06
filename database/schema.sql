-- Lizzart Explorer - MariaDB Schema v3
-- Workspaces desacopladas de usuários (cotas por workspace), segurança EdDSA JWT + Refresh Reuse Detection + AES-256-GCM,
-- perfis de desempenho dinâmicos, backups do banco de dados e uploads retomáveis 8-20MB

CREATE DATABASE IF NOT EXISTS `lizzart_explorer`
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE `lizzart_explorer`;

CREATE TABLE IF NOT EXISTS `users` (
  `id` CHAR(36) NOT NULL,
  `username` VARCHAR(64) NOT NULL,
  `first_name` VARCHAR(80) NOT NULL,
  `last_name` VARCHAR(80) NOT NULL,
  `password_hash` VARCHAR(255) NOT NULL,
  `role` ENUM('admin', 'user') NOT NULL DEFAULT 'user',
  `is_active` TINYINT(1) NOT NULL DEFAULT 1,
  `avatar_color` VARCHAR(32) NOT NULL DEFAULT '#10b981',
  `avatar_path` VARCHAR(255) NULL,
  `accent_color` VARCHAR(32) NOT NULL DEFAULT '#10b981',
  `layout_density` ENUM('normal', 'compact') NOT NULL DEFAULT 'normal',
  `default_view_mode` ENUM('grid', 'list') NOT NULL DEFAULT 'grid',
  `default_sort_by` ENUM('name', 'date', 'size') NOT NULL DEFAULT 'name',
  `default_sort_dir` ENUM('asc', 'desc') NOT NULL DEFAULT 'asc',
  `language` VARCHAR(8) NOT NULL DEFAULT 'en',
  `country` VARCHAR(8) NOT NULL DEFAULT 'US',
  `totp_secret` VARCHAR(512) NULL,
  `totp_enabled` TINYINT(1) NOT NULL DEFAULT 0,
  `totp_last_step` BIGINT NULL,
  `failed_login_count` INT NOT NULL DEFAULT 0,
  `locked_until` DATETIME NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_users_username` (`username`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `sessions` (
  `id` CHAR(36) NOT NULL,
  `user_id` CHAR(36) NOT NULL,
  `token_family` CHAR(36) NOT NULL,
  `refresh_token_hash` CHAR(128) NOT NULL,
  `previous_token_hash` CHAR(128) NULL,
  `rotated_at` DATETIME NULL,
  `rotation_count` INT NOT NULL DEFAULT 0,
  `device_label` VARCHAR(120) NULL,
  `ip_address` VARCHAR(64) NULL,
  `user_agent` VARCHAR(255) NULL,
  `last_used_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `expires_at` DATETIME NOT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_sessions_refresh_hash` (`refresh_token_hash`),
  KEY `idx_sessions_prev_hash` (`previous_token_hash`),
  KEY `idx_sessions_family` (`token_family`),
  KEY `idx_sessions_user` (`user_id`),
  KEY `idx_sessions_expires` (`expires_at`),
  CONSTRAINT `fk_sessions_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `workspaces` (
  `id` CHAR(36) NOT NULL,
  `name` VARCHAR(120) NOT NULL,
  `slug` VARCHAR(80) NOT NULL,
  `description` VARCHAR(255) NULL,
  `color` VARCHAR(32) NOT NULL DEFAULT '#10b981',
  `quota_bytes` BIGINT NOT NULL DEFAULT 10737418240,
  `used_bytes` BIGINT NOT NULL DEFAULT 0,
  `is_active` TINYINT(1) NOT NULL DEFAULT 1,
  `created_by` CHAR(36) NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_workspaces_slug` (`slug`),
  CONSTRAINT `fk_workspaces_creator` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `workspace_members` (
  `id` CHAR(36) NOT NULL,
  `workspace_id` CHAR(36) NOT NULL,
  `user_id` CHAR(36) NOT NULL,
  `role` ENUM('manager', 'editor', 'viewer') NOT NULL DEFAULT 'editor',
  `assigned_by` CHAR(36) NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_ws_member` (`workspace_id`, `user_id`),
  KEY `idx_ws_member_user` (`user_id`),
  CONSTRAINT `fk_ws_member_ws` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_ws_member_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_ws_member_assigner` FOREIGN KEY (`assigned_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `storage_nodes` (
  `id` CHAR(36) NOT NULL,
  `workspace_id` CHAR(36) NOT NULL,
  `created_by` CHAR(36) NULL,
  `parent_id` CHAR(36) NULL,
  `type` ENUM('folder', 'file') NOT NULL,
  `name` VARCHAR(255) NOT NULL,
  `mime_type` VARCHAR(190) NULL,
  `size_bytes` BIGINT NOT NULL DEFAULT 0,
  `disk_path` VARCHAR(512) NULL,
  `sha256` CHAR(64) NULL,
  `is_note` TINYINT(1) NOT NULL DEFAULT 0,
  `is_starred` TINYINT(1) NOT NULL DEFAULT 0,
  `is_trashed` TINYINT(1) NOT NULL DEFAULT 0,
  `trashed_at` DATETIME NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_nodes_ws_parent_trash` (`workspace_id`, `parent_id`, `is_trashed`),
  KEY `idx_nodes_ws_star` (`workspace_id`, `is_starred`, `is_trashed`),
  KEY `idx_nodes_disk_path` (`disk_path`),
  KEY `idx_nodes_name` (`name`),
  CONSTRAINT `fk_nodes_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_nodes_creator` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_nodes_parent` FOREIGN KEY (`parent_id`) REFERENCES `storage_nodes` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `user_starred_nodes` (
  `user_id` CHAR(36) NOT NULL,
  `node_id` CHAR(36) NOT NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`user_id`, `node_id`),
  KEY `idx_user_starred_node` (`node_id`),
  KEY `idx_user_starred_user_created` (`user_id`, `created_at`),
  CONSTRAINT `fk_user_starred_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_user_starred_node` FOREIGN KEY (`node_id`) REFERENCES `storage_nodes` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `memory_albums` (
  `id` CHAR(36) NOT NULL,
  `workspace_id` CHAR(36) NOT NULL,
  `created_by` CHAR(36) NULL,
  `name` VARCHAR(160) NOT NULL,
  `description` VARCHAR(500) NULL,
  `cover_node_id` CHAR(36) NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_albums_ws_updated` (`workspace_id`, `updated_at`),
  CONSTRAINT `fk_albums_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_albums_creator` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_albums_cover` FOREIGN KEY (`cover_node_id`) REFERENCES `storage_nodes` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `memory_album_items` (
  `album_id` CHAR(36) NOT NULL,
  `node_id` CHAR(36) NOT NULL,
  `added_by` CHAR(36) NULL,
  `added_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`album_id`, `node_id`),
  KEY `idx_album_items_node` (`node_id`),
  KEY `idx_album_items_added` (`album_id`, `added_at`),
  CONSTRAINT `fk_album_items_album` FOREIGN KEY (`album_id`) REFERENCES `memory_albums` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_album_items_node` FOREIGN KEY (`node_id`) REFERENCES `storage_nodes` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_album_items_added_by` FOREIGN KEY (`added_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `audio_playlists` (
  `id` CHAR(36) NOT NULL,
  `workspace_id` CHAR(36) NOT NULL,
  `created_by` CHAR(36) NULL,
  `name` VARCHAR(160) NOT NULL,
  `description` VARCHAR(500) NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_playlists_ws_updated` (`workspace_id`, `updated_at`),
  CONSTRAINT `fk_playlists_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_playlists_creator` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `audio_playlist_items` (
  `playlist_id` CHAR(36) NOT NULL,
  `node_id` CHAR(36) NOT NULL,
  `position` INT NOT NULL DEFAULT 0,
  `added_by` CHAR(36) NULL,
  `added_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`playlist_id`, `node_id`),
  KEY `idx_playlist_items_node` (`node_id`),
  KEY `idx_playlist_items_pos` (`playlist_id`, `position`, `added_at`),
  CONSTRAINT `fk_playlist_items_playlist` FOREIGN KEY (`playlist_id`) REFERENCES `audio_playlists` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_playlist_items_node` FOREIGN KEY (`node_id`) REFERENCES `storage_nodes` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_playlist_items_added_by` FOREIGN KEY (`added_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `upload_sessions` (
  `id` CHAR(36) NOT NULL,
  `workspace_id` CHAR(36) NOT NULL,
  `user_id` CHAR(36) NOT NULL,
  `parent_id` CHAR(36) NULL,
  `fingerprint` VARCHAR(255) NOT NULL,
  `file_name` VARCHAR(255) NOT NULL,
  `mime_type` VARCHAR(190) NOT NULL DEFAULT 'application/octet-stream',
  `total_bytes` BIGINT NOT NULL,
  `uploaded_bytes` BIGINT NOT NULL DEFAULT 0,
  `temp_path` VARCHAR(512) NOT NULL,
  `status` ENUM('uploading', 'completed', 'aborted') NOT NULL DEFAULT 'uploading',
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_upload_lookup` (`user_id`, `workspace_id`, `fingerprint`, `status`),
  CONSTRAINT `fk_upload_workspace` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_upload_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `node_permissions` (
  `id` CHAR(36) NOT NULL,
  `node_id` CHAR(36) NOT NULL,
  `user_id` CHAR(36) NOT NULL,
  `granted_by` CHAR(36) NULL,
  `permission` ENUM('viewer', 'editor') NOT NULL DEFAULT 'viewer',
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_node_user` (`node_id`, `user_id`),
  KEY `idx_perm_user` (`user_id`),
  CONSTRAINT `fk_perm_node` FOREIGN KEY (`node_id`) REFERENCES `storage_nodes` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_perm_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_perm_granted_by` FOREIGN KEY (`granted_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `share_links` (
  `id` CHAR(36) NOT NULL,
  `node_id` CHAR(36) NOT NULL,
  `created_by` CHAR(36) NULL,
  `token` VARCHAR(64) NOT NULL,
  `password_hash` VARCHAR(255) NULL,
  `expires_at` DATETIME NULL,
  `max_downloads` INT NULL,
  `download_count` INT NOT NULL DEFAULT 0,
  `is_active` TINYINT(1) NOT NULL DEFAULT 1,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_share_token` (`token`),
  KEY `idx_share_node` (`node_id`),
  CONSTRAINT `fk_share_node` FOREIGN KEY (`node_id`) REFERENCES `storage_nodes` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_share_creator` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `db_backups` (
  `id` CHAR(36) NOT NULL,
  `file_name` VARCHAR(255) NOT NULL,
  `file_path` VARCHAR(512) NOT NULL,
  `size_bytes` BIGINT NOT NULL DEFAULT 0,
  `sha256` CHAR(64) NOT NULL,
  `method` ENUM('mariadb-dump', 'sql-native', 'uploaded') NOT NULL DEFAULT 'mariadb-dump',
  `compressed` TINYINT(1) NOT NULL DEFAULT 1,
  `created_by` CHAR(36) NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_backups_created` (`created_at`),
  CONSTRAINT `fk_backup_creator` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `audit_logs` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `user_id` CHAR(36) NULL,
  `action` VARCHAR(64) NOT NULL,
  `target_type` VARCHAR(32) NULL,
  `target_id` CHAR(36) NULL,
  `details` TEXT NULL,
  `ip_address` VARCHAR(64) NULL,
  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_audit_created` (`created_at`),
  KEY `idx_audit_user` (`user_id`),
  CONSTRAINT `fk_audit_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `system_settings` (
  `setting_key` VARCHAR(64) NOT NULL,
  `setting_value` TEXT NOT NULL,
  `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`setting_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
