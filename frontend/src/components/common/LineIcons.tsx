import { SvgIcon, type SvgIconProps } from '@mui/material';

// Consistent optical weight across the dock, feature grid and task headers.
function lineIcon(d: string) {
  return function LineIcon(props: SvgIconProps) {
    return <SvgIcon {...props}>
      <path d={d} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </SvgIcon>;
  };
}

export const Rehab = lineIcon('M3 12h4l3-8 4 16 3-8h4');
export const Contact = lineIcon('M7 4h10a5 5 0 0 1 5 5v4a5 5 0 0 1-5 5h-6l-6 3v-3.5A5 5 0 0 1 2 13V9a5 5 0 0 1 5-5ZM8 11h.1m3.9 0h.1m3.9 0h.1');
export const Discover = lineIcon('M5 3h3q2 0 2 2v3q0 2-2 2H5q-2 0-2-2V5q0-2 2-2Zm11 0h3q2 0 2 2v3q0 2-2 2h-3q-2 0-2-2V5q0-2 2-2ZM5 14h3q2 0 2 2v3q0 2-2 2H5q-2 0-2-2v-3q0-2 2-2Zm11 0h3q2 0 2 2v3q0 2-2 2h-3q-2 0-2-2v-3q0-2 2-2Z');
export const Profile = lineIcon('M8 7a4 4 0 1 0 8 0 4 4 0 1 0-8 0ZM4 21c0-9 16-9 16 0Z');
export const Patients = lineIcon('M5 8a3.5 3.5 0 1 0 7 0 3.5 3.5 0 1 0-7 0ZM2 20c0-8 13-8 13 0ZM15 5c5 0 5 7 0 7m2 2.5q5 1 5 5.5h-3');
export const Assistant = lineIcon('M10 4Q11 12 18 13Q11 14 10 22Q9 14 2 13Q9 12 10 4ZM19 2v6m-3-3h6');
export const Tasks = lineIcon('M4 6l1.5 1.5L9 4M4 13l1.5 1.5L9 11M4 20l1.5 1.5L9 18M13 6h8m-8 7h8m-8 7h8');
export const Calendar = lineIcon('M6 5h12q3 0 3 3v10q0 3-3 3H6q-3 0-3-3V8q0-3 3-3ZM7 3v4m10-4v4M3 10h18M8 15h3');
export const Book = lineIcon('M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14');
export const Bell = lineIcon('M6 10a6 6 0 0 1 12 0q0 5 2.5 7h-17Q6 15 6 10ZM10 20q2 2 4 0M12 4V2');
export const Back = lineIcon('M15 4l-8 8 8 8');
export const Microphone = lineIcon('M9 5a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0ZM5 10v1a7 7 0 0 0 14 0v-1M12 18v4M9 22h6');
export const Folder = lineIcon('M3 7q0-2 2-2h5l2 3h7q2 0 2 2v8q0 2-2 2H5q-2 0-2-2ZM3 11h18');
export const Monitor = lineIcon('M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2ZM3 12h5l2-4 4 8 2-4h5');
export const Report = lineIcon('M5 5q0-2 2-2h7l5 5v11q0 2-2 2H7q-2 0-2-2ZM13 3v6h6M9 13h6m-6 4h4');
export const Chart = lineIcon('M3 4v14q0 2 2 2h16M8 15v-4m5 4V5m5 10V8');
