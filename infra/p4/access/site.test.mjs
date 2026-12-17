import assert from "node:assert/strict";
import {test} from "node:test";
import {siteOrigin} from "./access.mjs";

test("Origin is derived from explicit private IPv4 settings",()=>{
  for(const host of ["127.0.0.1","10.47.0.20","172.16.0.20","192.168.10.20"]){
    assert.equal(siteOrigin({RADIO_BIND:host}),"https://"+host+":18080");
    assert.equal(siteOrigin({RADIO_BIND:host,RADIO_PORT:"23456"}),"https://"+host+":23456");
  }
  assert.equal(siteOrigin({P4_LOCAL_ROOT:"fixture",RADIO_BIND:"8.8.8.8"}),"https://127.0.0.1:18443");
});

test("bad configuration fails before a service is started",()=>{
  assert.throws(()=>siteOrigin({}));
  for(const host of ["bad.invalid","8.8.8.8","172.32.0.8","0.0.0.0","10.1.2.3@else.invalid","10.1.2.3/"]){
    assert.throws(()=>siteOrigin({RADIO_BIND:host}));
  }
  for(const port of ["0","80","65536","bad","8080/path",""]){
    assert.throws(()=>siteOrigin({RADIO_BIND:"10.2.0.10",RADIO_PORT:port}));
  }
});
