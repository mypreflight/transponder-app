export type DashboardView = 'rich' | 'simple';

export interface ViewPreference {
  read(): Promise<DashboardView>;
  remember(view: DashboardView): Promise<void>;
}
