--[[
    DutyCam · English locale. Copy this file to add a language (e.g. de.lua with
    Locales.de = { ... }) and set Config.Locale. Missing keys fall back to English.
    Placeholders: {name}
]]

Locales = Locales or {}

Locales.en = {
    -- Notifications
    camera_on            = 'Body camera powered on.',
    camera_off           = 'Body camera powered off.',
    camera_on_denied     = 'You are not allowed to use a body camera.',
    camera_requires_duty = 'You must be on duty to use your body camera.',
    recording_started    = 'Recording started — {reason}.',
    recording_stopped    = 'Recording stopped.',
    recording_stop_denied = 'Recording cannot be stopped while {reason} is active.',
    recording_start_denied = 'You are not allowed to start recordings.',
    recording_stop_not_allowed = 'You are not allowed to stop recordings.',
    recording_needs_camera = 'Power on your body camera first.',
    recording_indicator_only = 'Evidence capture is not installed — this recording is indicator-only.',
    duty_on              = 'On duty — {department}.',
    duty_off             = 'Off duty.',
    duty_denied          = 'You are not allowed to go on duty in {department}.',
    duty_no_department   = 'You do not have access to any department.',
    settings_denied      = 'You are not allowed to change body camera settings.',
    settings_saved       = 'Settings saved.',
    profile_saved        = 'Officer profile saved.',
    profile_invalid_callsign = 'Callsign must look like {example}.',
    profile_locked       = 'Your officer profile is managed by the server.',
    rate_limited         = 'Slow down — too many requests.',
    duty_still_on        = 'DutyCam duty ended, but you are still on duty through {source}.',
    duty_choose          = 'Choose your department in the DutyCam menu.',
    duty_unknown_department = 'Unknown department "{department}".',
    recording_camera_off = 'Recording did not start — your body camera is off.',
    recording_not_on_duty = 'Recording did not start — you are not on duty.',
    recording_no_permission = 'Recording did not start — you do not have body camera access.',
    recording_continued  = 'Recording continues in a new segment.',
    settings_rejected    = 'Some settings are enforced by the server and were not changed.',

    -- Trigger labels used in notifications when a config label is missing
    reason_manual        = 'manual',

    -- Commands (chat suggestions + FiveM key binding descriptions)
    cmd_settings = 'DutyCam: open body camera menu',
    cmd_camera   = 'DutyCam: power body camera on/off',
    cmd_record   = 'DutyCam: start/stop recording',
    cmd_duty     = 'DutyCam: go on/off duty',
    cmd_duty_arg = 'department id, or "off"',

    -- Overlay
    overlay_rec   = 'REC',
    overlay_ready = 'READY',

    -- Settings menu (NUI)
    ui_title = 'Body camera',
    ui_close = 'Close',
    ui_tab_camera = 'Camera', ui_tab_display = 'Display', ui_tab_audio = 'Audio',
    ui_tab_recording = 'Recording', ui_tab_officer = 'Officer', ui_tab_duty = 'Duty', ui_tab_about = 'About',
    ui_locked = 'Set by the server',
    ui_saved = 'Saved', ui_saving = 'Saving…', ui_reset = 'Reset to defaults', ui_reset_confirm = 'Reset all your display and audio settings?',
    ui_on = 'On', ui_off = 'Off', ui_power_on = 'Power on', ui_power_off = 'Power off',
    ui_camera_power = 'Camera power', ui_camera_power_hint = 'Powers the body camera and shows its overlay.',
    ui_recording = 'Recording', ui_start_recording = 'Start recording', ui_stop_recording = 'Stop recording',
    ui_state_off = 'Powered off', ui_state_ready = 'Ready — not recording', ui_state_recording = 'Recording',
    ui_state_stopping = 'Stopping in {seconds}s', ui_active_triggers = 'Active triggers',
    ui_evidence_connected = 'Evidence capture connected', ui_evidence_missing = 'Evidence capture not installed — recordings are indicator-only',
    ui_overlay_visible = 'Show overlay', ui_profile = 'Camera profile', ui_profile_department = 'Department default',
    ui_position = 'Position', ui_scale = 'Size', ui_offset_x = 'Horizontal offset', ui_offset_y = 'Vertical offset',
    ui_date_format = 'Date format', ui_time_format = 'Time format', ui_timezone = 'Time zone',
    ui_tz_server = 'Server time', ui_tz_utc = 'UTC', ui_tz_local = 'My computer', ui_profile_default = 'Profile default',
    ui_lines = 'Overlay lines', ui_preview = 'Live preview',
    ui_field_datetime = 'Date & time', ui_field_device = 'Device / camera ID', ui_field_unit = 'Unit',
    ui_field_officer = 'Officer name', ui_field_department = 'Department', ui_field_status = 'Recording status',
    ui_field_trigger = 'Trigger', ui_field_community = 'Community name',
    ui_volume = 'Volume', ui_power_sounds = 'Power on/off sounds', ui_record_sounds = 'Recording start/stop sounds',
    ui_own_beep = 'Recording beep (my camera)', ui_other_cues = "Hear other cameras' power and recording sounds nearby",
    ui_other_beeps = 'Hear other cameras beeping nearby', ui_test_sound = 'Test',
    ui_triggers_intro = 'These situations start a recording automatically. The server decides which are active for your department.',
    ui_trigger_enabled = 'Enabled', ui_trigger_disabled = 'Disabled by server', ui_trigger_hold = 'records {seconds}s after the event',
    ui_trigger_tail = 'keeps recording {seconds}s after it ends',
    ui_manual_stop_allowed = 'You can stop recordings manually.', ui_manual_stop_blocked = 'Recordings started automatically cannot be stopped manually while the situation is active.',
    ui_officer_name = 'Display name', ui_callsign = 'Callsign', ui_badge = 'Badge number', ui_save_profile = 'Save profile',
    ui_callsign_example = 'Example: {example}', ui_from_integration = 'Provided by {source}',
    ui_unit_id = 'Unit ID', ui_camera_id = 'Camera ID',
    ui_duty_status_on = 'On duty — {department}', ui_duty_status_off = 'Off duty', ui_duty_via = 'via {source}',
    ui_go_on_duty = 'Go on duty', ui_go_off_duty = 'Go off duty', ui_switch_department = 'Switch',
    ui_no_departments = 'You do not have access to any department.',
    ui_source_dutycam = 'DutyCam', ui_source_ers = 'ERS', ui_source_nightshifts = 'Night Shifts', ui_source_api = 'another resource',
    ui_about_tagline = 'Record. Review. Preserve.', ui_about_by = 'by Bonez Workshop',
    ui_keybinds = 'Controls', ui_keybinds_hint = 'Rebind in GTA Settings → Key Bindings → FiveM.',
    ui_integrations = 'Integrations', ui_running = 'running', ui_not_running = 'not detected',
    ui_version = 'Version',
}
