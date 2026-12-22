--[[
    DutyCam · config/departments.lua

    Define as many departments and service types as you like — nothing in
    DutyCam is hard-coded to police. Each department is gated by an ACE
    permission (default: dutycam.department.<id>), see docs/PERMISSIONS.md.

    Department fields
      id              unique, lowercase letters/digits/underscore (used in ACE names)
      name            full name
      abbreviation    short code shown on overlays (e.g. LSPD)
      color           hex colour used in the UI
      serviceType     id from Config.ServiceTypes
      permission      (optional) ACE object required to go on duty in this department
      profiles        bodycam profiles members may choose (ids from config/profiles.lua)
      defaultProfile  profile used until the player chooses one
      callsign        { pattern = JS regular expression, example = '1A23' }
      unitIdFormat    how the unit ID is displayed: {abbr} {callsign} {badge} {name}
      cameraIdFormat  camera serial format: {abbr} {serial} (7 digits, stable per player)
      recording       per-department recording rules (override config/recording.lua)
                        allowManualStop, minDurationSeconds, maxDurationSeconds,
                        triggers = { <triggerId> = { enabled = false, holdSeconds = …, stopDelaySeconds = … } }
      evidence        rules used by dutycam-evidence:
                        viewDepartments = departments whose evidence this department's
                                          members may see with dutycam.evidence.view.department
                                          (their own department is always included)
                        retention       = overrides of dutycam-evidence Config.Retention for
                                          this department's items, e.g.
                                          { archiveAfterDays = 7, purgeTrashAfterDays = 14 }
                                          (leave a value out to use the default; 0 = never)
]]

Config = Config or {}

Config.ServiceTypes = {
    { id = 'police',    label = 'Police' },
    { id = 'sheriff',   label = 'Sheriff' },
    { id = 'state',     label = 'State Police' },
    { id = 'highway',   label = 'Highway Patrol' },
    { id = 'fire',      label = 'Fire' },
    { id = 'ems',       label = 'Emergency Medical Services' },
    { id = 'corrections', label = 'Corrections' },
    { id = 'transport', label = 'Transportation' },
    { id = 'security',  label = 'Security' },
    { id = 'tow',       label = 'Tow & Recovery' },
}

Config.Departments = {
    {
        id = 'lspd',
        name = 'Los Santos Police Department',
        abbreviation = 'LSPD',
        color = '#3B82F6',
        serviceType = 'police',
        profiles = { 'sentinel', 'vanguard', 'standard' },
        defaultProfile = 'sentinel',
        callsign = { pattern = '^[0-9]{1,2}[A-Z]{1,2}[0-9]{1,3}$', example = '1A23' },
        unitIdFormat = '{callsign}',
        cameraIdFormat = 'X{serial}',
        recording = {},
        evidence = { viewDepartments = { 'lspd' } },
    },
    {
        id = 'bcso',
        name = "Blaine County Sheriff's Office",
        abbreviation = 'BCSO',
        color = '#B45309',
        serviceType = 'sheriff',
        profiles = { 'sentinel', 'vanguard', 'standard' },
        defaultProfile = 'vanguard',
        callsign = { pattern = '^[0-9]{1,2}-[0-9]{1,3}$', example = '4-12' },
        unitIdFormat = '{abbr} {callsign}',
        cameraIdFormat = 'BC{serial}',
        recording = {},
        evidence = { viewDepartments = { 'bcso' } },
    },
    {
        id = 'sahp',
        name = 'San Andreas Highway Patrol',
        abbreviation = 'SAHP',
        color = '#0EA5E9',
        serviceType = 'highway',
        profiles = { 'sentinel', 'vanguard', 'standard' },
        defaultProfile = 'sentinel',
        callsign = { pattern = '^[0-9]{1,2}[A-Z][0-9]{1,3}$', example = '7H14' },
        unitIdFormat = '{callsign}',
        cameraIdFormat = 'HP{serial}',
        recording = {},
        evidence = { viewDepartments = { 'sahp' } },
    },
    {
        id = 'lsfd',
        name = 'Los Santos Fire Department',
        abbreviation = 'LSFD',
        color = '#DC2626',
        serviceType = 'fire',
        profiles = { 'standard', 'vanguard' },
        defaultProfile = 'standard',
        callsign = { pattern = '^(E|T|R|BC)[0-9]{1,3}$', example = 'E7' },
        unitIdFormat = '{callsign}',
        cameraIdFormat = 'FD{serial}',
        recording = {
            -- Fire crews are rarely armed: no weapon-discharge recordings.
            triggers = { weapon_discharge = { enabled = false } },
        },
        evidence = { viewDepartments = { 'lsfd', 'ems' } },
    },
    {
        id = 'ems',
        name = 'San Andreas Medical Services',
        abbreviation = 'SAMS',
        color = '#16A34A',
        serviceType = 'ems',
        profiles = { 'standard', 'vanguard' },
        defaultProfile = 'standard',
        callsign = { pattern = '^M[0-9]{1,3}$', example = 'M12' },
        unitIdFormat = '{callsign}',
        cameraIdFormat = 'MD{serial}',
        recording = {
            triggers = { weapon_discharge = { enabled = false } },
        },
        evidence = { viewDepartments = { 'ems' } },
    },
    {
        id = 'tow',
        name = 'San Andreas Recovery Services',
        abbreviation = 'SARS',
        color = '#CA8A04',
        serviceType = 'tow',
        profiles = { 'standard' },
        defaultProfile = 'standard',
        callsign = { pattern = '^T[0-9]{1,3}$', example = 'T4' },
        unitIdFormat = '{callsign}',
        cameraIdFormat = 'TW{serial}',
        recording = {
            triggers = { weapon_discharge = { enabled = false } },
        },
        -- Tow footage is rarely needed for long: archive after a week.
        evidence = { viewDepartments = { 'tow' }, retention = { archiveAfterDays = 7 } },
    },
}
