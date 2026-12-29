export type Box = { code: string; weight: number; length: number; width: number; height: number };
export type Line = { id: string; box: string; qty: number; checked: number; received: number };
export type Shipment = {
  id: string; status: string; reference: string; center: string; appointment: string; created: string;
  boxes: Box[]; lines: Line[]; history: {at:string;status:string;actor:string}[];
};
export type Item = {
  id: string; sku: string; title: string; variation: string; mlb: string; variant: string;
  positiveSince?:string|null; mapped?:string|null; photo: string|null; barcode: string|null; inventory: string|null; local: number|null;
  available: number|null; restricted: boolean; details: Record<string,number>; total: number|null;
  unavailable: number|null; observed: string|null; cost: number|null; suggested: number|null;
  urgency:string|null; history:{start:string;end:string;sold:number;out:number}[];
  send:number|null; transit:number; planned:number; daily:number|null; coverage:number|null;
  trend:number|null; need:number|null; reason:string; risk:string;
};
export type Sale = {id:string;day:string;order:string;qty:number;gross:number|null;fee:number|null;full:boolean};
export type Movement = {id:string;inventory:string;at:string;type:string;delta:number;available:number|null;reference:string|null};
export type Ticket = {id:string;kind:'issue'|'withdrawal'|'cost';category:string;item:string;ref:string;qty:number;value:number|null;due:string;notes:string;state:string;at:string};
export type Settings = {days:number;period:number;lead:number;safety:number;idle:number;aging:number};
export type Data = {
  unknown?:number; scanned?:number; discovered?:number; since?:string|null; alerts?:string[]; items: Item[]; sales: Sale[]; shipments: Shipment[]; movements: Movement[]; tickets:Ticket[];
  settings:Settings; last:string|null; errors:string[]; pending:boolean; paused:boolean; now:string;
};
