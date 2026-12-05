// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Governed} from "../src/governance/Governed.sol";
import {SeedList} from "../src/SeedList.sol";

/// TRD 6.4, 9.2–9.3: the seed-list hash is changed only by the governed account.
contract SeedListTest is Test {
    event SeedListUpdated(uint64 indexed version, bytes32 previousHash, bytes32 newHash);

    address gov = makeAddr("gov");
    address next = makeAddr("next");
    address alice = makeAddr("alice");
    SeedList s;

    function setUp() public {
        s = new SeedList(gov);
    }

    function test_initialState() public view {
        assertEq(s.governance(), gov);
        assertEq(s.seedListHash(), bytes32(0));
        assertEq(s.version(), 0);
    }

    function test_constructorRejectsZeroGovernance() public {
        vm.expectRevert(Governed.ZeroGovernance.selector);
        new SeedList(address(0));
    }

    function test_updateStoresHashBumpsVersionAndEmits() public {
        bytes32 h1 = keccak256("seed-v1");
        vm.expectEmit(true, false, false, true, address(s));
        emit SeedListUpdated(1, bytes32(0), h1);
        vm.prank(gov);
        s.update(h1);
        assertEq(s.seedListHash(), h1);
        assertEq(s.version(), 1);

        bytes32 h2 = keccak256("seed-v2");
        vm.expectEmit(true, false, false, true, address(s));
        emit SeedListUpdated(2, h1, h2);
        vm.prank(gov);
        s.update(h2);
        assertEq(s.seedListHash(), h2);
        assertEq(s.version(), 2);
    }

    function test_updateRejectsZeroHash() public {
        vm.prank(gov);
        vm.expectRevert(SeedList.ZeroHash.selector);
        s.update(bytes32(0));
    }

    function test_updateNonGovernanceReverts() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Governed.NotGovernance.selector, alice));
        s.update(keccak256("x"));
    }

    function test_rotationMovesUpdateRight() public {
        vm.prank(gov);
        s.setGovernance(next);
        assertEq(s.governance(), next);

        vm.prank(gov);
        vm.expectRevert(abi.encodeWithSelector(Governed.NotGovernance.selector, gov));
        s.update(keccak256("x"));

        vm.prank(next);
        s.update(keccak256("x"));
        assertEq(s.version(), 1);
    }

    function test_setGovernanceNonGovernanceReverts() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Governed.NotGovernance.selector, alice));
        s.setGovernance(alice);
    }
}
