export interface SelectItemOption {
  value: string;
  label: string;
}

/** Menentukan apakah departemen termasuk divisi mesin operasional 24 jam (multi-shift). */
export function isMachineDept(dept: string = ''): boolean {
  const d = dept.toLowerCase();
  return d.includes('machining') || d.includes('mould') || d.includes('mesin') || d.includes('dies');
}

export const EMPLOYEE_ROLE_OPTIONS: SelectItemOption[] = [
  { value: 'Operator CNC', label: 'Operator CNC' },
  { value: 'Teknisi Moulding', label: 'Teknisi Moulding' },
  { value: 'CAD/CAM & Design Engineer', label: 'CAD/CAM & Design Engineer' },
  { value: 'Marketing & Sales', label: 'Marketing & Sales' },
  { value: 'Staff Administrasi / HR', label: 'Staff Administrasi / HR' },
  { value: 'QC Inspector', label: 'QC Inspector' },
  { value: 'Teknisi Maintenance', label: 'Teknisi Maintenance' },
  { value: 'Supervisor Produksi', label: 'Supervisor Produksi' },
];

export const DEPARTMENT_OPTIONS: SelectItemOption[] = [
  { value: 'Machining CNC', label: 'Machining CNC (Mesin 24 Jam)' },
  { value: 'Mould Making', label: 'Mould Making (Mesin 24 Jam)' },
  { value: 'Engineering & Design', label: 'Engineering & Design (Non-Shift)' },
  { value: 'Marketing & Sales', label: 'Marketing & Sales (Non-Shift)' },
  { value: 'Administrasi & HR', label: 'Administrasi & HR (Non-Shift)' },
  { value: 'QC (Quality Control)', label: 'QC (Quality Control)' },
  { value: 'Maintenance & Utility', label: 'Maintenance & Utility' },
];

export const SHIFT_OPTIONS: SelectItemOption[] = [
  { value: 'Shift 1 (Pagi)', label: 'Shift 1 (Pagi 07.00 - 15.00)' },
  { value: 'Shift 2 (Siang)', label: 'Shift 2 (Siang 15.00 - 23.00)' },
  { value: 'Shift 3 (Malam)', label: 'Shift 3 (Malam 23.00 - 07.00)' },
  { value: 'Non-Shift (Jam Kantor)', label: 'Non-Shift (Jam Kantor 08.00 - 17.00)' },
];
