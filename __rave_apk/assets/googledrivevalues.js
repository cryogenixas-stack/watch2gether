(function() {
  function getUserId() {
    const firstLevel = __initData[0]
    const secondLevelKey = Object.keys(firstLevel)[0]
    const secondLevel = firstLevel[secondLevelKey][27]
    const thirdLevelKey = Object.keys(secondLevel)[0]
    const shouldBeUserId = secondLevel[thirdLevelKey][17]
    return shouldBeUserId;
  }
  function getAPIKey() {
    // [0].qa[9].qa[32].qa[36]
    const firstLevel = __initData[0]
    const secondLevelKey = Object.keys(firstLevel)[0]
    const secondLevel = firstLevel[secondLevelKey][9]
    const thirdLevelKey = Object.keys(secondLevel)[0]
    const thirdLevel = secondLevel[thirdLevelKey][32]
    const fourthLevelKey = Object.keys(thirdLevel)[0]
    const fourthLevel = thirdLevel[fourthLevelKey][36]
    return fourthLevel;
  }
  const userId = getUserId();
  if ( userId === undefined ) {
    console.error("GoogleDriveSelection userId not found");
    return;
  }
  const hashFuncEntry = Object.entries(window).find(([funcName, funcBody]) => typeof funcBody === "function" && funcBody.toString().includes("SAPISIDHASH"))
  if ( hashFuncEntry === undefined ) {
    console.error("GoogleDriveSelection hashFunc not found");
    return;
  }
  const hashFuncRef = hashFuncEntry[1];
  const timestampHash = hashFuncRef([{key: "u", value: userId}]);
  const hash = hashFuncRef();
  const apiKey = getAPIKey();
  window.JSInterface.handleGoogleValues(
    JSON.stringify({
      timestampHash,
      hash,
      apiKey,
    })
  );
})();