function stageKeyToReceiptBook() {
  var src = PropertiesService.getScriptProperties().getProperty('GEMINI_API_KEY') || '';
  var ss = SpreadsheetApp.openById('14EABJ_7_8H0rJaB-kSqrLLd4GN7Q-UA_iOC-4nNDPCk');
  var sh = ss.getSheetByName('_setup') || ss.insertSheet('_setup');
  sh.getRange(1, 1).setValue(src);
  Logger.log('staged len=' + src.length);
}
