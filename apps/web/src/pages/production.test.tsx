import {cleanup,render,screen} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {afterEach,it,vi,expect} from "vitest";
import {api} from "../lib/api";
import {Production} from "./production";

afterEach(()=>{cleanup();vi.restoreAllMocks();});
const editor={provider:"deepseek",model:"deepseek-flash",models:{deepseek:["deepseek-flash"],openai:["gpt-5-mini"]},
  enabled:false, configured:false,stored:false,voiceFolders:[],editFolders:[],editUploads:false,editRss:false};
const settings={editor,availableFolders:["N"],eligibleFolders:["N"],availableVoices:[],preferUnheardNotes:true,
  defaultMode:"daily" as const,defaultVoice:"stella",ttsProvider:"deepseek" as const};

it("keeps voice, upload and feed permissions separate and clears the secret input",async()=>{
  const user=userEvent.setup();
  const save=vi.spyOn(api,"saveEditor").mockResolvedValue({...editor,provider:"openai",model:"gpt-5-mini",configured:true,enabled:true});
  render(<Production settings={settings}/>);
  await user.click(screen.getByLabelText("默认使用 AI 编辑"));
  await user.selectOptions(screen.getByLabelText("模型提供商"),"openai");
  await user.type(screen.getByLabelText("API Key"),"sample");
  await user.click(screen.getByLabelText(/允许将选中的 RSS/));
  await user.click(screen.getByRole("button",{name:"保存编辑与授权"}));
  expect(save).toHaveBeenCalledWith(expect.objectContaining({model:"gpt-5-mini",editRss:true,editUploads:false,voiceFolders:[],enabled:true}));
  expect(screen.getByLabelText("API Key")).toHaveValue("");
});

it("only queues a feed article after preview and explicit submission",async()=>{
  const user=userEvent.setup();
  vi.spyOn(api,"feeds").mockResolvedValue([{url:"https://example.com/rss",title:"科学频道",updated:"2026-12-13",stories:[
    {title:"今天的星空",id:"article",text:"抬头看星星",date:"",author:"",link:"",summary:true}]}]);
  const queue=vi.spyOn(api,"queueGeneration").mockResolvedValue({jobId:"test",status:"queued"});
  render(<Production settings={settings}/>);
  await user.click(screen.getByText("查看全部订阅"));
  await user.click(await screen.findByText(/科学频道/));
  await user.click(screen.getByText(/今天的星空/));
  expect(screen.getByText("抬头看星星")).toBeVisible();
  expect(queue).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button",{name:/同意交给 DeepSeek/}));
  expect(queue).toHaveBeenCalledWith({mode:"interactive",storyId:"article",consent:"deepseek"});
});
