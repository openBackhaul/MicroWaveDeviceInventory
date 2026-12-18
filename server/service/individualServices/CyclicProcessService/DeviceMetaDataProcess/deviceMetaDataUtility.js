'use strict';

const onfAttributes = require('onf-core-model-ap/applicationPattern/onfModel/constants/OnfAttributes');
const RestClient = require('../../rest/client/dispacher');
const utility = require('../../utility');
const deviceControlConstructUtility = require('./deviceControlConstructUtility');
const individualServicesService = require('../../../IndividualServicesService');
const deviceMetaDataCacheUpdate = require('./DeviceMetaDataCacheUpdate');
const slidingWindowHandler = require('./SlidingWindowHandler');

/**
 * This function gets netconf data of devices connected to given controller 
 * 
 * @returns {List} deviceList - list of devicelist responded from controller
 */
exports.getLiveDeviceMetaDataListFromController = async function () {
  return new Promise(async function (resolve, reject) {
    try {
      // controllerInternalPathToMountPoint
      let controllerInternalPathToMountPoint = await utility.getStringValueForStringProfileNameAsync("controllerInternalPathToMountPoint");
      let fieldsPathToDeviceStatus = await utility.getStringValueForStringProfileNameAsync("PromptForEmbeddingCausesCyclicLoadingOfDeviceStatusFromController.fieldsFilter");
      let urlToGetDeviceStatusFromController = controllerInternalPathToMountPoint + "?fields=" + fieldsPathToDeviceStatus;
      const finalUrl = common[0].tcpConn + '/' + urlToGetDeviceStatusFromController;
      const Authorization = common[0].key;
      const result = await RestClient.dispatchEvent(finalUrl, 'GET', '', Authorization);
      if (result.status == 200) {
        let deviceList = result["data"]["network-topology:topology"][0].node;
        resolve(deviceList);
      } else {
        reject("Error in retrieving device status list from ODL. (" + result.status + " - " + result.statusText + ")");
      }
    } catch (error) {
      reject(error);
    }
  });
}

/**
 * This function retrieved device meta data list from Elasticsearch at configured index
 * 
 * @returns {List} esMetaDataList - list of deviceMetadatalist responded from ES
 */
exports.readDeviceMetaDataListFromElasticSearch = function () {
  return new Promise(async function (resolve, reject) {
    try {
      let esMetaDataList = [];
      let result = await utility.ReadRecords("DeviceMetaDataList");
      if (result != undefined) {
        esMetaDataList = result["DeviceMetaDataList"];
      }
      resolve(esMetaDataList);
    } catch (error) {
      reject(error);
    }
  })
}

/**
 * This function writes device meta data list to Elasticsearch at given index
 * 
 * @param {String} deviceList - stringified list of deviceMetadatalist for writing/updating to ES at configured index
 */
exports.writeDeviceMetaDataListToElasticsearch = function (deviceList) {
  return new Promise(async function (resolve, reject) {
    try {
      let deviceListToWrite = '{"DeviceMetaDataList":' + deviceList + '}';
      let result = await utility.recordRequest(deviceListToWrite, "DeviceMetaDataList");
      if (result.took !== undefined) {
        resolve(true);
      } else {
        reject("Error in writing DeviceMetaDataList list to elasticsearch.")
      }
    } catch (error) {
      reject(error);
    }
  })
}

/**
 * This function writes device list to Elasticsearch at given index
 * 
 * @param {String} deviceList - stringified list of devicelist for writing/updating to ES at configured index
 */
exports.writeConnecedDevicesToElasticsearch = function (deviceList) {
  return new Promise(async function (resolve, reject) {
    try {
      const deviceListToWrite = '{"DeviceList":' + deviceList + '}';
      let result = await utility.recordRequest(deviceListToWrite, "DeviceList");
      if (result.took !== undefined) {
        resolve(true);
      } else {
        reject("Error in writing Connected Devices list to elasticsearch.")
      }
    } catch (error) {
      reject(error);
    }
  })
}


/**
 * This function validates whether a non-connected device crossed it's retention period in ES
 * 
 * @param {String} changedToDisconnectedTime - time at which the device has been changed from connected to dis-connected state
 * @returns {Boolean} isDeviceCrossedRetentionPeriod - true if the incoming timestamp crossed retention period - false otherwise
 */
exports.isDeviceCrossedRetentionPeriod = async function (changedToDisconnectedTime) {
  let isDeviceCrossedRetentionPeriod = false;
  try {
    let currentTime = Date.now();
    if (changedToDisconnectedTime) {
      let diffTime = currentTime - new Date(changedToDisconnectedTime).getTime();
      let profileInstance = await utility.getIntegerProfileForIntegerName("metadataRetentionPeriod");
      let integerValue = profileInstance[onfAttributes.INTEGER_PROFILE.PAC][onfAttributes.INTEGER_PROFILE.CONFIGURATION][onfAttributes.INTEGER_PROFILE.INTEGER_VALUE];
      let unit = profileInstance[onfAttributes.INTEGER_PROFILE.PAC][onfAttributes.INTEGER_PROFILE.CAPABILITY][onfAttributes.INTEGER_PROFILE.UNIT];

      let metadataTableRetentionPeriod = await utility.calculateTimeInMilliSeconds(integerValue, unit);

      if (diffTime > metadataTableRetentionPeriod) {
        isDeviceCrossedRetentionPeriod = true;
      }
    } else {
      return false;
    }
  } catch (error) {
  }
  return isDeviceCrossedRetentionPeriod;
}

/**
 * This function returns the device-type of given mount-name
 * 
 * @param {String} mountName - node-id for which the device-type shall be found
 * @returns {String} deviceType - device-type calculated from air-interface/type-of-equipment from cache CC
 *                     default - "unknown" - if device-type could not be found
 */
exports.getDeviceTypeOfMountName = async function (mountName) {
  let deviceType = "unknown";
  try {
    let urlToGetCCFromCache = await deviceControlConstructUtility.getControlConstructPathForCache(mountName);
    let fieldsPathToDeviceType = await utility.getStringValueForStringProfileNameAsync("PromptForEmbeddingCausesCyclicLoadingOfDeviceTypeInfo.fieldsFilter");
    let urlToGetDeviceType = urlToGetCCFromCache + "?fields=" + fieldsPathToDeviceType;
    const result = await individualServicesService.getCachedControlConstruct(urlToGetDeviceType);
    // let ltpList = result["core-model-1-4:control-construct"][0]["logical-termination-point"];
    // let airInterfaceLtpList = ltpList.filter(ltp => ltp["layer-protocol"][0].hasOwnProperty("air-interface-2-0:air-interface-pac"));
    const equipmentData = result["core-model-1-4:control-construct"][0]["equipment-augment-1-0:control-construct-pac"];
    deviceType = await exports.getMatchingDeviceType(equipmentData);
    return deviceType;
  } catch (error) {
    return "unknown";
  }
}

/**
 * This function parses given airInterfaceLtpList to find the device-type
 * 
 * @param {Object} equipmentData - equipment data containing the type of equipment
 * @returns {String} deviceType - device-type calculated from air-interface/type-of-equipment 
 *                     default - "unknown" - if device-type could not be found
 */
exports.getMatchingDeviceType = async function (equipmentData) {
  try {
    let deviceType = "unknown";
    let mappingList = await utility.getMappingListForRegexProfile("deviceTypeMapping");
    const typeOfEquipment = equipmentData["device-model-name"];
    let regexPattern;
    for (let j = 0; j < mappingList.length; j++) {
      regexPattern = mappingList[j][onfAttributes.REGEX_PATTERN_MAPPING_PROFILE.REGEX_STRING];
      regexPattern = regexPattern.replace(/\\\\s/g, '\\s');
      let regexParts = regexPattern.match(/^\/(.+)\/([a-z]*)$/i);
      let pattern = regexParts[1];
      let flag = regexParts[2];
      regexPattern = new RegExp(pattern, flag);
      if (regexPattern.test(typeOfEquipment)) {
        deviceType = mappingList[j][onfAttributes.REGEX_PATTERN_MAPPING_PROFILE.MAP_TO_STRING];
        break;
      }
    }

    return deviceType;
  } catch (error) {
    return "unknown";
  }
}

/**
 * This function gives vendor name of given device-type
 * 
 * @param {String} deviceType - device-type calculated from air-interface/type-of-equipment 
 * @returns {String} vendor - matching vendor name of given deviceType by regex
 *                     default - "unknown" - if vendor-name or deviceType could not be found
 */
exports.getVendorNameForDeviceType = async function (deviceType) {
  try {
    let vendor = "unknown";
    let mappingList = await utility.getMappingListForRegexProfile("vendorFromDeviceTypeMapping");
    let regexPattern;
    for (let i = 0; i < mappingList.length; i++) {
      regexPattern = mappingList[i][onfAttributes.REGEX_PATTERN_MAPPING_PROFILE.REGEX_STRING];
      regexPattern = new RegExp(regexPattern);
      if (regexPattern.test(deviceType)) {
        vendor = mappingList[i][onfAttributes.REGEX_PATTERN_MAPPING_PROFILE.MAP_TO_STRING];
        break;
      }
    }
    return vendor;
  } catch (error) {
    return "unknown";
  }
}

exports.updateDevicesList = async function (mountname, connectionStatus) {
  try {
    let deviceList = await utility.ReadRecords("DeviceList");
    // Get the array
    deviceList = deviceList["DeviceList"];

    let entry = deviceList.filter(d => d["node-id"] == mountname)[0];
    if (entry) { // if exist update the entry
      const idx = deviceList.findIndex(function (device) {
        return device["node-id"] == mountname;
      });

      if (idx < 0) {
        console.error("Mountname not found in the list, do not proceed");
        return "Error";
      }
      entry["netconf-node-topology:connection-status"] = connectionStatus;
      deviceList[idx] = entry;
    } else { // otherwise update it as new entry
      const newEntry = {
        'node-id': mountname,
        'netconf-node-topology:connection-status': connectionStatus,
        "netconf-node-topology:schema-cache-directory": "unknown"
      }
      deviceList.push(newEntry);
    }

    await exports.writeConnecedDevicesToElasticsearch(JSON.stringify(deviceList));
    console.log("Device List updated");
  } catch (e) {
    console.error(e);
    console.error("Device List NOT updated");
  }
}


/**
 * This function either creates or updates or remove DeviceMetadata in cache
 * 
 * @param {String} mountName - node-id
 * @param {String} connectionStatus - "connected" or "unable-to-connect" or "connecting"
 * @returns {Boolean} true if successfully updated
 */
exports.updateMetaData = async function (mountName, connectionStatus) {
  let dataUpdated = false;
  try {
    let deviceData = await deviceMetaDataCacheUpdate.getDeviceMetaData(mountName);
    if (connectionStatus == "connected") {
      if (deviceData) {
        if (deviceData["connection-status"] != "connected") {
          deviceData["changed-to-disconnected-time"] = null;
        }
        deviceData["connection-status"] = connectionStatus;
      } else {
        deviceData = {
          "mount-name": mountName,
          "connection-status": connectionStatus,
          "changed-to-disconnected-time": null,
          "added-to-device-list-time": new Date().toJSON(),
          "last-complete-control-construct-update-time-attempt": new Date(0).toJSON(),
          "last-successful-complete-control-construct-update-time": null,
          "last-control-construct-notification-update-time": null,
          "number-of-partial-updates-since-last-complete-update": 0,
          "schema-cache-directory": null,
          "device-type": "unknown",
          "vendor": "unknown"
        }
      }
      dataUpdated = await deviceMetaDataCacheUpdate.createOrUpdateDeviceMetaData(deviceData);
      if (dataUpdated) {
        dataUpdated = await exports.updateDeviceMetadataPriorityList(deviceData);
      }

      if (dataUpdated) {
        console.log(`Device metadata update for ${mountName} SUCCESS`);
      } else {
        console.error(`Device metadata update for ${mountName} FAILED`);
        return false;
      }
    } else {
      let historicalControlConstructPolicy = await utility.getStringValueForStringProfileNameAsync("historicalControlConstructPolicy");
      if (historicalControlConstructPolicy == "keep-on-disconnect") {
        let isDeviceCrossedRetentionPeriod = await exports.isDeviceCrossedRetentionPeriod(deviceData["changed-to-disconnected-time"]);
        if (!isDeviceCrossedRetentionPeriod) {
          if (!deviceData["changed-to-disconnected-time"]) {
            deviceData["changed-to-disconnected-time"] = new Date().toJSON();
          }
          deviceData["connection-status"] = connectionStatus;
          deviceData["number-of-partial-updates-since-last-complete-update"] = 0;
          deviceData["last-complete-control-construct-update-time-attempt"] = new Date(0).toJSON();
          await deviceMetaDataCacheUpdate.createOrUpdateDeviceMetaData(deviceData);
          await exports.updateDeviceMetadataPriorityList(deviceData);
        } else {
          await exports.removeDeviceDataFromCache(mountName);
        }
      } else {
        dataUpdated = await exports.removeDeviceDataFromCache(mountName);
        if (dataUpdated) {
          console.log(`Device metadata removal for ${mountName} success`)
        } else {
          console.log(`Device metadata removal for ${mountName} failed`);
          return false;
        }
      }
    }
    await deviceMetaDataCacheUpdate.deviceMetaDataListSync();
    return true;
  } catch (error) {
    return false;
  }
}

/**
 * This function updates DeviceMetadataPriorityList in cache
 * 
 * @param {Object} deviceMetaData - meta-data of device
 * @returns {Boolean} true if successfully updated
 */
exports.updateDeviceMetadataPriorityList = async function (deviceMetaData) {
  try {
    let keys = ["mount-name", "connection-status", "last-complete-control-construct-update-time-attempt"];
    let deviceData = keys.reduce((acc, key) => {
      if (key in deviceMetaData) acc[key] = deviceMetaData[key];
      return acc;
    }, {});
    await slidingWindowHandler.createOrUpdateDevice(deviceData);
    return true;
  } catch (error) {
    return false;
  }
}

/**
 * This function removes entry from DeviceMetadataPriorityList in cache
 * 
 * @param {Object} mountName - node-id
 * @returns {Boolean} true if successfully updated
 */
exports.removeDeviceDataFromCache = async function (mountName) {
  let isDeleted = false;
  try {
    isDeleted = await slidingWindowHandler.removeMetaDataOfDevice(mountName);

    if (isDeleted) {
      await deviceMetaDataCacheUpdate.removeDevicemetadata(mountName);
    }

    if (isDeleted) {
      console.log(`************************* attempting to CC of ${mountName} from ES **************************`);
      let indexAlias = common[1].indexAlias;
      let ret = await individualServicesService.deleteRecordFromElasticsearch(indexAlias, '_doc', mountName);
      console.log('*************************' + ret.result, '**************************');
      return true;
    }
  } catch (error) {
  }
  return false;
}

//-----------------------------------these functions are part of notifications. This shall be updated. 

/**
 * This function 
 *   - updates the existing metadata of a device 
 *   - add new entry of non-existing meta-data
 *   - checks for maxRetentionPeriod and remove the meta-data of a device if value exceeds
 * 
 * @param {*} mountName node-id of the device for which the meta-data shall be updated
 * @param {*} connectionStatus new value of connection-status
 */
exports.updateMDTableForDeviceStatusChange = async function (mountName, connectionStatus, timestamp) {
  try {
    let metaDataListFromElasticSearch = await exports.readDeviceMetaDataListFromElasticSearch()
      .catch(error => {
        throw error;
      });
    let found = false;
    for (let i = 0; i < metaDataListFromElasticSearch.length; i++) {
      if (metaDataListFromElasticSearch[i]["mount-name"] == mountName) {
        found = true;
        let existingConnectionStatus = metaDataListFromElasticSearch[i]["connection-status"];
        if (existingConnectionStatus != connectionStatus) {
          if (metaDataListFromElasticSearch[i]["connection-status"] == "unable-to-connect" || "connecting" && connectionStatus == "connected") {
            metaDataListFromElasticSearch[i]["connection-status"] = "connected";
            metaDataListFromElasticSearch[i]["changed-to-disconnected-time"] = null;
            metaDataListFromElasticSearch[i]["added-to-device-list-time"] = currentTime;
            metaDataListFromElasticSearch[i]["number-of-partial-updates-since-last-complete-update"] = 0;
          } else if (metaDataListFromElasticSearch[i]["connection-status"] == "connected" && connectionStatus == "unable-to-connect" || "connecting") {
            metaDataListFromElasticSearch[i]["connection-status"] = connectionStatus;
            metaDataListFromElasticSearch[i]["changed-to-disconnected-time"] = timestamp;
            metaDataListFromElasticSearch[i]["added-to-device-list-time"] = null;
            metaDataListFromElasticSearch[i]["last-complete-control-construct-update-time"] = null;
            metaDataListFromElasticSearch[i]["last-control-construct-notification-update-time"] = null;
            metaDataListFromElasticSearch[i]["number-of-partial-updates-since-last-complete-update"] = 0;
          }

          // Try to update vendor/
          const deviceType = getDeviceTypeOfMountName(mountName);
          if (deviceType != "unknown") {
            console.log("Updating metadata with vendor and device model");
            metaDataListFromElasticSearch[i]["device-type"] = deviceType;
            metaDataListFromElasticSearch[i]["vendor"] = getVendorNameForDeviceType(deviceType)
          }

          await exports.writeDeviceMetaDataListToElasticsearch(metaDataListFromElasticSearch);
        } else {
          if (connectionStatus != "connected") {
            let isDeviceCrossedRetentionPeriod = await exports.isDeviceCrossedRetentionPeriod(metaDataListFromElasticSearch[i]["changed-to-disconnected-time"]);
            if (isDeviceCrossedRetentionPeriod) {
              metaDataListFromElasticSearch.splice(i, 1);
              await exports.writeDeviceMetaDataListToElasticsearch(metaDataListFromElasticSearch);
              console.log("removed device's meta data from list that crossed maximum retention period ", mountName);
            } else {
              console.log("skipped removing device's meta data from list since maximum retention period not crossed ", mountName)
            }
          }
        }
      }
    }

    if (!found) {
      let deviceMetaData = {
        "mount-name": mountName,
        "connection-status": connectionStatus,
        "changed-to-disconnected-time": null,
        "added-to-device-list-time": null,
        "last-complete-control-construct-update-time": null,
        "last-control-construct-notification-update-time": null,
        "number-of-partial-updates-since-last-complete-update": 0,
        "schema-cache-directory": null,
        "vendor": "unknown",
        "device-type": "unknown"
      };

      if (connectionStatus == "connected") {
        deviceMetaData["added-to-device-list-time"] = timestamp;
      } else {
        deviceMetaData["changed-to-disconnected-time"] = timestamp;
      }

      metaDataListFromElasticSearch.push(deviceMetaData);
      await exports.writeDeviceMetaDataListToElasticsearch(metaDataListFromElasticSearch);
    }
  } catch (error) {
    return error;
  }
}

/**
 * This function 
 *   - updates the existing metadata of a device for partial control-construct update
 * 
 * @param {*} mountName node-id of the device for which the meta-data shall be updated
 * @param {*} timestamp time received in notification
 */
exports.updateMDTableForPartialCCUpdate = async function (mountName, timestamp = '') {
  try {
    let metaDataListFromElasticSearch = await exports.readDeviceMetaDataListFromElasticSearch()
      .catch(error => {
        throw error;
      });
    let found = false;
    for (let i = 0; i < metaDataListFromElasticSearch.length; i++) {
      if (metaDataListFromElasticSearch[i]["mount-name"] == mountName) {
        found = true;
        metaDataListFromElasticSearch[i]["last-control-construct-notification-update-time"] = timestamp;
        let updateCounter = metaDataListFromElasticSearch[i]["number-of-partial-updates-since-last-complete-update"];
        metaDataListFromElasticSearch[i]["number-of-partial-updates-since-last-complete-update"] = updateCounter + 1;

        if (metaDataListFromElasticSearch[i]["device-type"] == "unknown") {
          // Try to update vendor/
          console.log("Updating metadata with vendor and device model");
          const deviceType = getDeviceTypeOfMountName(mountName);
          if (deviceType != "unknown") {
            metaDataListFromElasticSearch[i]["device-type"] = deviceType;
            metaDataListFromElasticSearch[i]["vendor"] = getVendorNameForDeviceType(deviceType)
          }
        }

        await exports.writeDeviceMetaDataListToElasticsearch(metaDataListFromElasticSearch);
      }
    }

    if (!found) {
      console.log("*******************meta data for requested resource is not present in meta-data table*********************");
    }
  } catch (error) {
    return error;
  }
}

/**
* This function 
*   - updates the existing metadata of a device for complete control-construct update
* 
* @param {*} mountName node-id of the device for which the meta-data shall be updated
* @param {*} timestamp time received in notification
*/
exports.updateMDTableForCompleteCCUpdate = async function (mountName, timestamp = '') {
  try {
    let metaDataListFromElasticSearch = await exports.readDeviceMetaDataListFromElasticSearch()
      .catch(error => {
        throw error;
      });
    let found = false;
    for (let i = 0; i < metaDataListFromElasticSearch.length; i++) {
      if (metaDataListFromElasticSearch[i]["mount-name"] == mountName) {
        found = true;
        metaDataListFromElasticSearch[i]["last-complete-control-construct-update-time"] = timestamp;
        metaDataListFromElasticSearch[i]["number-of-partial-updates-since-last-complete-update"] = 0;

        if (metaDataListFromElasticSearch[i]["device-type"] == "unknown") {
          console.log("Updating metadata with vendor and device model");
          // Try to update vendor/
          const deviceType = getDeviceTypeOfMountName(mountName);
          if (deviceType != "unknown") {
            metaDataListFromElasticSearch[i]["device-type"] = deviceType;
            metaDataListFromElasticSearch[i]["vendor"] = getVendorNameForDeviceType(deviceType)
          }
        }
        await exports.writeDeviceMetaDataListToElasticsearch(metaDataListFromElasticSearch);
      }
    }

    if (!found) {
      console.log("*******************meta data for requested resource is not present in meta-data table*********************");
    }
  } catch (error) {
    return error;
  }
}

