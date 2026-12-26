// Items of the shared left navigation <cy-side-nav> (CYID docs/SHARED_SIDE_NAV.md). Look, phone drawer and keyboard live in the component.
const frame='M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z';
const square=(x,y)=>`M${x+1} ${y}h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1z`;
export const navGroups=tabs=>[
  {label:'圖片類型',items:[
    [frame,'M7 8h10M7 12h6','M14 16a2 2 0 1 0 4 0a2 2 0 1 0-4 0'],
    [frame,'M7 8h10M7 12h10M7 16h6'],
    [square(3,3),square(14,3),square(3,14),square(14,14)],
    ['M4 20h4L19 9l-4-4L4 16z','m13 7 4 4']
  ].map((icon,i)=>({key:'tab'+i,label:tabs[i],icon}))},
  {label:'工具',items:[
    {key:'batch',label:'批次出圖',icon:['M4 6h16M4 12h16M4 18h10']},
    {key:'backup',label:'備份與還原',icon:['M12 3v12m0 0-4-4m4 4 4-4','M4 17v3h16v-3']}
  ]}
];
