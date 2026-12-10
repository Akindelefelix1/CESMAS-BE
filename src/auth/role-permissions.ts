export const institutionRoles = ['Institution Administrator', 'Registrar', 'Vice Chancellor', 'Dean', 'HOD', 'Class Tutor', 'Lecturer', 'Course Adviser', 'Finance Officer', 'Bursar', 'HR Officer', 'Librarian', 'Research Officer', 'QA Officer', 'ICT Administrator', 'Applicant', 'Student', 'Parent / Sponsor', 'Alumnus'] as const;
export type InstitutionRole = typeof institutionRoles[number];
export type PermissionFlags = { view: boolean; create: boolean; approve: boolean; export: boolean };
export const systemModules = [
  { path: '/', label: 'Overview' }, { path: '/calendar', label: 'Calendar' },
  { path: '/admissions', label: 'Admissions' }, { path: '/students', label: 'Students' },
  { path: '/academics', label: 'Academics' }, { path: '/teaching-staff', label: 'Teaching staff & times' },
  { path: '/registration', label: 'Course registration' }, { path: '/teaching', label: 'Teaching & learning' },
  { path: '/attendance', label: 'Attendance' }, { path: '/examinations', label: 'Examinations' },
  { path: '/results', label: 'Results & transcripts' }, { path: '/grading', label: 'Grading system' },
  { path: '/deferments', label: 'Deferments' }, { path: '/counselling', label: 'Guidance & counselling' },
  { path: '/office-hours', label: 'Office hours' }, { path: '/finance', label: 'Finance' },
  { path: '/library', label: 'E-Library' }, { path: '/hr', label: 'Human Resources' },
  { path: '/research', label: 'Research' }, { path: '/quality', label: 'Quality & accreditation' },
  { path: '/communication', label: 'Announcements' }, { path: '/reports', label: 'Reports & analytics' },
  { path: '/administration', label: 'Administration' }, { path: '/ai', label: 'AI assistants' },
] as const;

const visiblePaths: Partial<Record<InstitutionRole, string[]>> = {
  'Institution Administrator': systemModules.map((item) => item.path),
  Registrar: ['/', '/calendar', '/admissions', '/students', '/academics', '/teaching-staff', '/registration', '/attendance', '/examinations', '/results', '/grading', '/reports', '/administration', '/communication'],
  'Vice Chancellor': ['/', '/calendar', '/students', '/academics', '/admissions', '/finance', '/hr', '/research', '/quality', '/reports', '/communication'],
  Dean: ['/', '/calendar', '/students', '/academics', '/teaching-staff', '/registration', '/teaching', '/attendance', '/examinations', '/grading', '/results', '/quality', '/reports', '/communication'],
  HOD: ['/', '/calendar', '/students', '/academics', '/teaching-staff', '/registration', '/teaching', '/attendance', '/examinations', '/grading', '/results', '/office-hours', '/communication'],
  'Class Tutor': ['/', '/calendar', '/students', '/academics', '/teaching-staff', '/registration', '/teaching', '/attendance', '/examinations', '/grading', '/office-hours', '/communication'],
  Lecturer: ['/', '/calendar', '/academics', '/teaching-staff', '/registration', '/teaching', '/attendance', '/examinations', '/grading', '/results', '/office-hours', '/communication'],
  'Course Adviser': ['/', '/calendar', '/students', '/academics', '/registration', '/teaching', '/examinations', '/grading', '/results', '/office-hours', '/communication'],
  'Finance Officer': ['/', '/calendar', '/finance', '/reports', '/communication'], Bursar: ['/', '/calendar', '/finance', '/reports', '/communication'],
  'HR Officer': ['/', '/calendar', '/hr', '/reports', '/communication'], Librarian: ['/', '/calendar', '/library', '/teaching', '/communication'],
  'Research Officer': ['/', '/calendar', '/research', '/library', '/reports', '/communication'], 'QA Officer': ['/', '/calendar', '/quality', '/academics', '/results', '/reports', '/communication'],
  Applicant: ['/', '/calendar', '/my-application'], Student: ['/', '/calendar', '/my-application', '/academics', '/registration', '/teaching', '/attendance', '/examinations', '/grading', '/results', '/deferments', '/counselling', '/office-hours', '/library', '/communication'],
  'Parent / Sponsor': ['/', '/calendar', '/results', '/communication'], Alumnus: ['/', '/calendar', '/results', '/library', '/communication'],
};
const createPaths: Partial<Record<InstitutionRole, string[]>> = {
  'Institution Administrator': systemModules.map((item) => item.path),
  Registrar: ['/admissions', '/students', '/academics', '/teaching-staff', '/registration', '/attendance', '/examinations', '/results', '/grading', '/reports', '/administration', '/communication', '/calendar'],
  'Vice Chancellor': ['/communication'],
  Dean: ['/academics', '/teaching-staff', '/teaching', '/attendance', '/examinations', '/grading', '/communication'],
  HOD: ['/academics', '/teaching-staff', '/teaching', '/attendance', '/examinations', '/grading', '/office-hours', '/communication'],
  'Class Tutor': ['/teaching-staff', '/teaching', '/attendance', '/grading', '/office-hours', '/calendar'], Lecturer: ['/attendance', '/grading', '/office-hours'],
  'Course Adviser': ['/registration', '/teaching', '/office-hours'], Student: ['/deferments', '/counselling', '/office-hours'], 'Finance Officer': ['/finance'], Bursar: ['/finance'],
  'HR Officer': ['/hr', '/communication'], Librarian: ['/library'], 'Research Officer': ['/research', '/library'], 'QA Officer': ['/quality', '/results'],
};
const approvePaths: Partial<Record<InstitutionRole, string[]>> = {
  'Institution Administrator': systemModules.map((item) => item.path), Registrar: ['/admissions', '/registration', '/attendance', '/examinations', '/results', '/grading', '/finance', '/administration', '/calendar'], Librarian: ['/library'],
  Dean: ['/registration', '/attendance', '/examinations', '/results', '/grading'], HOD: ['/registration', '/attendance', '/examinations', '/results', '/grading'], Lecturer: ['/grading'], 'Course Adviser': ['/registration', '/teaching'], Bursar: ['/finance'], 'QA Officer': ['/quality', '/results'],
};
const exportPaths: Partial<Record<InstitutionRole, string[]>> = {
  'Institution Administrator': systemModules.map((item) => item.path), Registrar: ['/admissions', '/students', '/academics', '/attendance', '/examinations', '/results', '/grading', '/finance', '/reports', '/administration'],
  'Finance Officer': ['/finance', '/reports'], Bursar: ['/finance', '/reports'], 'QA Officer': ['/quality', '/results', '/reports'], 'Vice Chancellor': ['/reports'],
};

export function defaultPermissions(role: string): (typeof systemModules[number] & PermissionFlags)[] {
  if (!institutionRoles.includes(role as InstitutionRole)) return systemModules.map((module) => ({ ...module, view: false, create: false, approve: false, export: false }));
  const knownRole = role as InstitutionRole;
  const visible = new Set(visiblePaths[knownRole] ?? []);
  const creates = new Set(createPaths[knownRole] ?? []);
  const approves = new Set(approvePaths[knownRole] ?? []);
  const exportable = new Set(exportPaths[knownRole] ?? []);
  return systemModules.map((module) => ({ ...module, view: visible.has(module.path), create: visible.has(module.path) && creates.has(module.path), approve: visible.has(module.path) && approves.has(module.path), export: visible.has(module.path) && exportable.has(module.path) }));
}

export function effectivePermissions(role: string, overrides: { modulePath: string; view: boolean; create: boolean; approve: boolean; export: boolean }[]) {
  const byPath = new Map(overrides.map((item) => [item.modulePath, item]));
  return defaultPermissions(role).map((item) => {
    const saved = byPath.get(item.path);
    return saved ? { ...item, view: saved.view, create: saved.create, approve: saved.approve, export: saved.export } : item;
  });
}
