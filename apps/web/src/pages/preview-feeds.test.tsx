import {afterEach,it,expect,vi} from "vitest";
import {render,screen,cleanup} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {api} from "../lib/api";
import {PreviewFeeds} from "./preview-feeds";

afterEach(()=>{cleanup();vi.restoreAllMocks();});
const url="https://example.org/rss.xml";
const draft={title:"示例",url,updated:"",stories:[]};
const feed={...draft,total:50,stories:Array.from({length:25},(_,i)=>({
  id:String(i),title:i?"文章"+i:"<专题>",bridge:"feedbridge-v1:id",text:"<img src=x> 正文",date:"",link:"",author:"",summary:false
}))};

it("requires an explicit file action, renders literal text, shows window size and clears the preview",async()=>{
  const user=userEvent.setup();
  vi.spyOn(api,"feedDrafts").mockResolvedValue({feeds:[draft],manual:false});
  const read=vi.spyOn(api,"previewFeed").mockResolvedValue(feed);
  const {container}=render(<PreviewFeeds/>);
  await user.click(await screen.findByText(/离线预览/));
  expect(screen.queryByText("刷新预览")).toBeNull();
  const file=new File(["<rss/>"],"示例.xml",{type:"application/xml"});
  Object.defineProperty(file,"arrayBuffer",{value:async()=>new TextEncoder().encode("<rss/>").buffer});
  await user.upload(screen.getByLabelText(/订阅文件/),file);
  expect(read).not.toHaveBeenCalled();
  await user.click(screen.getByText("预览文件"));
  expect(read).toHaveBeenCalledWith({action:"previewFile",xml:"<rss/>"});
  await user.click(await screen.findByText("<专题>"));
  expect(screen.getByText(/共 50 篇，显示最近 25 篇，另有 25 篇未展示/)).toBeInTheDocument();
  expect(container.querySelector("img")).toBeNull();
  expect(screen.queryByText("制作节目")).toBeNull();
  await user.click(screen.getByText("清除预览"));
  expect(screen.queryByText("<专题>")).toBeNull();
});
it("shows refresh only when enabled and retains the previous preview on failures",async()=>{
  const user=userEvent.setup();
  vi.spyOn(api,"feedDrafts").mockResolvedValue({feeds:[draft],manual:true});
  const read=vi.spyOn(api,"previewFeed").mockResolvedValueOnce(feed).mockRejectedValueOnce(Error("读取失败"));
  render(<PreviewFeeds/>);
  await user.click(await screen.findByText(/手动刷新/));
  expect(read).not.toHaveBeenCalled();
  await user.click(screen.getByText("刷新预览"));
  expect(read).toHaveBeenCalledWith({action:"refresh",url});
  await user.click(screen.getByText("刷新预览"));
  expect(await screen.findByText(/仍显示上次预览/)).toBeInTheDocument();
  expect(screen.getByText("<专题>")).toBeInTheDocument();
});
