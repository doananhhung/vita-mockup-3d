import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { composeSceneBlueprint, listThemePresets, type ThemePresetId } from "./guide.js";
import { normalizeScene, type SceneConfigV2Input } from "./schema.js";

type Shot = SceneConfigV2Input["shots"][number];
type Motion = NonNullable<Shot["motion"]>["preset"] | "hold" | "pair";
type Animation = NonNullable<SceneConfigV2Input["overlays"]>[number]["enterAnimation"];
type Beat = [Motion, number, string];
type Story = [string, string, ThemePresetId, Animation, string, Beat[], string, string];

// Slug, search vocabulary, art direction, title animation, hook, timed proof, closing line, action.
const stories: Story[] = [
  ["launch","launch premium ra mắt sản phẩm","apple_light","mask_reveal","Một góc nhìn mới", [["hero_three_quarter",2.5,"Chạm để khám phá"],["hold",3,"Tất cả trong tầm tay"]],"Gặp phiên bản mới","Khám phá"],
  ["night-camera","camera cinema ảnh đêm","midnight_dark","blur_in","Khi phố lên đèn", [["low_angle_pitch_reveal",2.5,"Bắt ánh sáng"],["diagonal_macro_glide",2.5,"Giữ từng chi tiết"]],"Đêm qua ống kính","Mở máy ảnh"],
  ["morning","wellness meditation thiền thư giãn","warm_editorial","fade_up","Chậm lại một nhịp", [["hold",5,"Hít vào. Thở ra."]],"Một phút cho mình","Bắt đầu"],
  ["rgb-keys","rgb keyboard bàn phím theme","neon_dynamic","spring_pop","Hôm nay màu gì?", [["tilt_settle",2,"Chọn bảng màu"],["hold",3,"Gõ theo cách bạn thích"]],"Màu của riêng bạn","Thử giao diện"],
  ["wallet","fintech finance money chi tiêu tài chính","fintech_ice","slide_in","Tiền đi đâu?", [["hold",4,"Xem từng khoản chi"]],"Nắm rõ ngân sách","Xem báo cáo"],
  ["photo-edit","photo filter before after chỉnh ảnh trước sau","warm_editorial","word_stagger","Một tấm hình", [["pair",4,"Hai sắc thái"]],"Bạn chọn tông nào?","Thử bộ lọc"],
  ["notes","notes productivity ghi chú công việc","apple_light","fade_up","Ý hay vừa đến?", [["hold",4.5,"Ghi lại ngay"]],"Để mai còn nhớ","Tạo ghi chú"],
  ["ai-summary","ai assistant summarize tóm tắt văn bản","midnight_dark","char_blur_in","Quá nhiều chữ?", [["rise_in",2,"Dán văn bản"],["hold",3.5,"Đọc nhanh ý chính"]],"Giữ điều cần nhớ","Tạo tóm tắt"],
  ["run","fitness sport chạy bộ thể thao","neon_dynamic","slide_in","Sẵn sàng chưa?", [["orbit_showcase",2,"Bắt đầu chạy"],["hold",3,"Nhìn lại quãng đường"]],"Hẹn ở vạch đích","Chạy ngay"],
  ["focus","timer pomodoro tập trung đồng hồ","midnight_dark","scale_pop","Tắt xao nhãng", [["hold",5,"Một việc mỗi lần"]],"Đến giờ tập trung","Đặt hẹn giờ"],
  ["travel","trip travel maps du lịch bản đồ","fintech_ice","mask_reveal","Cuối tuần đi đâu?", [["hero_reveal",2.5,"Chọn điểm đến"],["hold",3,"Lưu hành trình"]],"Hẹn nhau ở đó","Lên lịch"],
  ["wallpaper","wallpaper gallery hình nền cá nhân hóa","neon_dynamic","word_stagger","Thay áo điện thoại", [["pair",3.5,"Sáng hay tối?"],["hero_outro",2,"Đặt làm hình nền"]],"Chọn gu của bạn","Xem bộ sưu tập"],
  ["learn","education vocabulary language học từ vựng","apple_light","spring_pop","Thử một từ mới", [["hold",4,"Đọc và nhắc lại"]],"Nhớ thêm một từ","Học tiếp"],
  ["recipes","food cooking recipe món ăn nấu ăn","warm_editorial","blur_in","Tối nay ăn gì?", [["gentle_float",2.5,"Chọn món"],["hold",3.5,"Làm theo từng bước"]],"Dọn bàn thôi","Xem công thức"],
  ["dashboard","data charts analytics dashboard số liệu biểu đồ","fintech_ice","fade_up","Nhìn toàn cảnh", [["tilt_settle",2,"Theo dõi xu hướng"],["hold",3,"Đọc từng chỉ số"]],"Bạn đã có câu trả lời","Xem chi tiết"]
];
const asset = (name: string) => fileURLToPath(new URL("../assets/director/" + name, import.meta.url));
const normalize = (s: string) => s.toLowerCase().normalize("NFD").replace(/\p{M}/gu,"").replaceAll("đ","d");
const inputs = (beats: Beat[]) => Math.max(beats.length, beats.some(([m]) => m === "pair") ? 2 : 1);

export interface DirectorTemplateEntry {
  id: string;
  tags: string;
  theme: ThemePresetId;
  hook: string;
  score: number;
  inputs: number;
  durationSec: number;
  cost: "low" | "medium" | "high";
  preview: string;
}

export interface ComposeDirectorOptions {
  screens?: string[];
  eco?: boolean;
  brand?: string;
  cta?: string;
  demo?: boolean;
}

export interface DirectorWorkflowTrack {
  id: "track_a" | "track_b" | "track_c" | "track_d";
  title: string;
  inputMedia: string;
  entrypoint: string;
}

/**
 * Routing catalog across all 4 production tracks, including v3.1 Track D
 * UI-driven 4-axis Story Grammar (`analyze-app --deep` + `grammars` + `compose-from-app`).
 */
export const DIRECTOR_WORKFLOW_TRACKS: readonly DirectorWorkflowTrack[] = [
  {
    id: "track_a",
    title: "App Recording Multi-Act",
    inputMedia: "Screen recording (.mp4/.mov)",
    entrypoint: "analyze-app <clip.mp4> -> compose --theme ... --blueprint launch_multi_act",
  },
  {
    id: "track_b",
    title: "Static Screenshot & Eco Storyboards",
    inputMedia: "Static screenshots (.png/.jpg)",
    entrypoint: "templates --query <topic> -> story --template <id> --screen <img.png> [--eco]",
  },
  {
    id: "track_c",
    title: "Hybrid Footage + Voice-Synced 3D Mastering",
    inputMedia: "Diffusion/live footage + voiceover + 3D UI",
    entrypoint: "align-voice <transcript.json> --scene <s.json> + probe --uv-grid",
  },
  {
    id: "track_d",
    title: "v3.1 UI-Driven Composable Story Grammar",
    inputMedia: "Raw app screen recording (.mp4/.mov) with auto hotspot + OS-artifact filtering",
    entrypoint: "grammars -> compose-from-app <clip.mp4> --style ... --camera-pack ... --text-pack ... --fx-pack ...",
  },
] as const;

export function listDirectorTemplates(query = ""): DirectorTemplateEntry[] {
  const words = new Set(normalize(query).split(/[^a-z0-9]+/).filter(Boolean));
  return stories.map(([id,tags,theme,,hook,beats]) => {
    const tokens = normalize(id+" "+tags).split(/[^a-z0-9]+/);
    const score = [...words].filter(w => tokens.includes(w)).length;
    const cost: "low" | "medium" | "high" = beats.some(([m])=>m==="pair" || m==="diagonal_macro_glide")
      ? "high"
      : beats.every(([m])=>m==="hold")
        ? "low"
        : "medium";
    return { id, tags, theme, hook, score, inputs: inputs(beats), durationSec: beats.reduce((n,b)=>n+b[1],3.5),
      cost,
      preview: asset(id+".jpg") };
  }).sort((a,b)=>b.score-a.score);
}

export function composeDirectorTemplate(id: string, options: ComposeDirectorOptions = {}): SceneConfigV2Input {
  const story = stories.find(s=>s[0]===id);
  if (!story) throw new Error("Unknown template. Run templates to list IDs.");
  const [, ,theme,animation,hook,beats,close,action] = story;
  const paths = options.demo ? Array.from({length:inputs(beats)},(_,i)=>asset(id+"-"+i+".png")) : options.screens ?? [];
  if ((options.demo && options.screens?.length) || paths.length!==inputs(beats) || paths.some(p=>!p.trim()))
    throw new Error(id+" needs "+inputs(beats)+" ordered --screen paths or --demo alone.");
  const palette = listThemePresets().find(t=>t.id===theme)!;
  const scene = composeSceneBlueprint({theme,blueprint:"quick_3act"});
  const shots: Shot[] = [{id:"intro",kind:"graphic",durationSec:1.5}];
  const overlays: NonNullable<SceneConfigV2Input["overlays"]> = [];
  function title(shotId:string,text:string,center=false) {
    overlays.push({id:shotId+"-title",shotId,kind:"headline",text,slot:center?"center":"top_safe",
      colorRgb:palette.inkRgb,accentRgb:palette.accentRgb,fontSizePx:center?110:86,fontWeight:800,
      enterAnimation:center?animation:"fade_up",exitAnimation:"none"});
  }
  const screen = (i:number)=>({path:resolve(paths[i]!),keepAudio:false,holdEndFrame:true});
  const hold = (yaw:number)=>({preset:"gentle_float" as const,yawStartDeg:yaw,yawEndDeg:yaw,pitchDeg:0,floatAmplitude:0});
  title("intro",hook,true);
  beats.forEach(([motion,durationSec,label],i)=>{
    const shotId="proof-"+(i+1);
    const shot:Shot={id:shotId,kind:"device",durationSec,shadow:{mode:"floating",opacity:.25}};
    if(motion==="pair"){
      shot.devices=[0,1].map(j=>({id:"panel-"+j,screenSegment:screen(j),
        viewport:{centerX:j?.73:.27,centerY:j?.62:.54,heightRatio:.49},
        motion:hold(j?-12:12)}));
    } else {
      const fixed = options.eco || motion==="hold";
      shot.viewport={centerX:.5,centerY:.585,heightRatio:.63};
      shot.motion=fixed ? hold(0) : {preset:motion,easing:"ease_in_out_sine",floatAmplitude:.0015};
      shot.screenSegment=screen(i);
      if(!fixed && motion==="diagonal_macro_glide") shot.glassReflectionIntensity=.55;
    }
    shots.push(shot);
    if(!options.eco && motion==="diagonal_macro_glide") return;
    title(shotId,label);
  });
  shots.push({id:"end",kind:"graphic",durationSec:2});
  title("end",options.brand ?? close,true);
  overlays.push({id:"action",kind:"cta_pill",slot:"center",shotId:"end",text:options.cta ?? action,
    fontSizePx:44,colorRgb:palette.ctaTextRgb,accentRgb:palette.ctaFillRgb,enterAnimation:"spring_pop",exitAnimation:"none"});
  const result:SceneConfigV2Input={...scene,shots,overlays,backgroundOrbs:[],edgeScrims:[]};
  normalizeScene(result);
  return result;
}
